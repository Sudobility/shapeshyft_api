import { randomBytes, randomUUID } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";
import { z } from "zod";
import { getModelsForProvider } from "@sudobility/shapeshyft_engine";
import type {
  ExtensionSession,
  ExtensionTarget,
  ExecutionResult,
} from "@sudobility/shapeshyft_service";
import {
  createMessageChannel,
  maxFrameBytes,
} from "shapeshyft-bridge/protocol";

const socketPath = "/api/v1/extension/socket";
const heartbeatMs = 20_000;
const idleMs = 300_000;
const maxConnections = 128;

const targetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("cloud"),
      provider: z.string(),
      model: z.string().min(1).max(256),
    })
    .strict(),
  z
    .object({
      kind: z.literal("cli"),
      provider: z.enum(["claude_code", "codex"]),
      model: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/)
        .optional(),
    })
    .strict(),
]);

const count = z.number().int().nonnegative().safe();
const resultSchema = z
  .object({
    v: z.literal(1),
    type: z.literal("result"),
    id: z.string(),
    content: z.unknown().refine(value => value !== undefined),
    usage: z
      .object({
        promptTokens: count,
        completionTokens: count,
        cachedInputTokens: count.optional(),
      })
      .strict()
      .optional(),
    finishReason: z
      .enum(["stop", "length", "content_filter", "tool_calls", "other"])
      .optional(),
    generatedMedia: z
      .array(
        z
          .object({
            type: z.enum(["image", "audio", "video"]),
            mimeType: z.string().max(128),
            data: z.string(),
            audioKind: z.enum(["voice", "music", "audio"]).optional(),
          })
          .strict()
      )
      .optional(),
  })
  .strict();

type Job = (error: string | undefined, value?: ExecutionResult) => void;
type Session = {
  token?: string;
  target?: ExtensionTarget;
  lastPong: number;
  idleSince: number;
  timer?: ReturnType<typeof setInterval>;
  handle?: ReturnType<typeof createMessageChannel>;
  jobs: Map<string, Job>;
};
type Socket = ServerWebSocket<Session>;

export function extensionSockets(extensionId?: string, now = Date.now) {
  if (extensionId && !/^[a-p]{32}$/.test(extensionId)) {
    throw new Error("Invalid SHAPESHYFT_EXTENSION_ID");
  }
  const sessions = new Map<string, Socket>();
  const connections = new Set<Socket>();

  function remove(ws: Socket) {
    clearInterval(ws.data.timer);
    connections.delete(ws);
    if (ws.data.token) sessions.delete(ws.data.token);
    for (const settle of ws.data.jobs.values()) settle("DISCONNECTED");
  }

  function close(ws: Socket, code: number, message: string) {
    remove(ws);
    ws.close(code, message);
  }

  function live(ws: Socket) {
    const time = now();
    if (
      ws.readyState !== 1 ||
      !connections.has(ws) ||
      time - ws.data.lastPong >= 3 * heartbeatMs ||
      (!ws.data.jobs.size && time - ws.data.idleSince >= idleMs)
    ) {
      close(ws, 1001, "Session expired");
      return false;
    }
    return true;
  }

  function send(ws: Socket, message: string) {
    if (ws.send(message) === 0) throw new Error("DISCONNECTED");
  }

  function register(ws: Socket, message: { type: string; target?: unknown }) {
    const target = targetSchema.parse(message.target);
    if (
      message.type !== "hello" ||
      (target.kind === "cloud" &&
        !getModelsForProvider(
          target.provider as import("@sudobility/shapeshyft_engine/types").LlmProvider
        ).includes(target.model))
    ) {
      throw new Error("BAD_TARGET");
    }
    const token = randomBytes(32).toString("base64url");
    ws.data.target = target as ExtensionTarget;
    ws.data.token = token;
    ws.data.idleSince = now();
    ws.data.lastPong = now();
    sessions.set(token, ws);
    clearTimeout(ws.data.timer);
    ws.data.timer = setInterval(() => {
      if (!live(ws)) return;
      try {
        send(ws, "ping");
      } catch {
        close(ws, 1001, "Heartbeat failed");
      }
    }, heartbeatMs);
    send(ws, JSON.stringify({ v: 1, type: "registered", token }));
  }

  function receive(
    ws: Socket,
    message: { type: string; id?: string; code?: string }
  ) {
    if (!ws.data.token) return register(ws, message);
    if (message.type !== "result" && message.type !== "error")
      throw new Error("BAD_MESSAGE");
    const settle =
      typeof message.id === "string" ? ws.data.jobs.get(message.id) : undefined;
    if (!settle) return;
    if (message.type === "error") {
      settle(
        message.code === "UNSUPPORTED" ||
          message.code === "TOO_LARGE" ||
          message.code === "DISCONNECTED"
          ? message.code
          : "PROVIDER_FAILED"
      );
      return;
    }
    const result = resultSchema.safeParse(message);
    if (!result.success) settle("PROVIDER_FAILED");
    else
      settle(undefined, {
        ...result.data,
        content: result.data.content,
      } as ExecutionResult);
  }

  function resolve(token: string): ExtensionSession | undefined {
    const socket = sessions.get(token);
    if (!socket || !live(socket)) return;
    const ws = socket;
    return {
      target: ws.data.target!,
      async execute(plan, { signal, timeoutMs }) {
        if (!live(ws) || signal.aborted) throw new Error("DISCONNECTED");
        if (ws.data.jobs.size >= 4) throw new Error("BUSY");
        const id = randomUUID();
        return new Promise((resolveJob, reject) => {
          function settle(error?: string, result?: ExecutionResult) {
            if (!ws.data.jobs.delete(id)) return;
            ws.data.handle?.discard(id);
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            if (!ws.data.jobs.size) ws.data.idleSince = now();
            if (error) reject(new Error(error));
            else resolveJob(result!);
          }
          function cancel(code: string) {
            settle(code);
            try {
              ws.data.handle?.send({ v: 1, type: "cancel", id });
            } catch {
              close(ws, 1001, "Cancel failed");
            }
          }
          const abort = () => cancel("DISCONNECTED");
          const timer = setTimeout(() => cancel("DEADLINE"), timeoutMs);
          ws.data.jobs.set(id, settle);
          signal.addEventListener("abort", abort, { once: true });
          try {
            ws.data.handle?.send({
              v: 1,
              type: "execute",
              id,
              timeoutMs,
              plan,
            });
          } catch (error) {
            if (error instanceof Error && error.message === "TOO_LARGE")
              settle("TOO_LARGE");
            else close(ws, 1001, "Dispatch failed");
          }
        });
      },
    };
  }

  return {
    resolve,
    websocket: {
      maxPayloadLength: maxFrameBytes,
      backpressureLimit: 96 * 1024 * 1024,
      closeOnBackpressureLimit: true,
      sendPings: false,
      open(ws: Socket) {
        if (connections.size >= maxConnections) return ws.close(1013, "Busy");
        connections.add(ws);
        ws.data.handle = createMessageChannel(
          (message: object) => send(ws, JSON.stringify(message)),
          (message: Parameters<typeof receive>[1]) => receive(ws, message),
          id => typeof id === "string" && ws.data.jobs.has(id)
        );
        ws.data.timer = setTimeout(
          () => close(ws, 1008, "Registration expired"),
          10_000
        );
      },
      message(ws: Socket, message: string | Buffer) {
        if (!live(ws)) return;
        if (message === "pong" && ws.data.token) {
          ws.data.lastPong = now();
          return;
        }
        try {
          if (typeof message !== "string") throw new Error("BAD_MESSAGE");
          ws.data.handle?.receive(JSON.parse(message));
        } catch {
          close(ws, 1008, "Unexpected message");
        }
      },
      close: remove,
    },
    handle(request: Request, server: Server<Session>) {
      if (new URL(request.url).pathname !== socketPath) return null;
      if (
        !extensionId ||
        request.headers.get("Origin") !== "chrome-extension://" + extensionId
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      if (connections.size >= maxConnections)
        return new Response("Busy", { status: 503 });
      const time = now();
      if (
        request.method !== "GET" ||
        !server.upgrade(request, {
          data: { lastPong: time, idleSince: time, jobs: new Map() },
        })
      )
        return new Response("WebSocket upgrade required", { status: 426 });
      return undefined;
    },
  };
}
