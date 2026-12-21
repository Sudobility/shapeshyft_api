import { endianness } from "node:os";
import { PROVIDER_MODELS } from "@sudobility/shapeshyft_engine";
import type { LLMRequest } from "@sudobility/shapeshyft_engine";
import type { LlmProvider } from "@sudobility/shapeshyft_engine/types";
import { z } from "zod";
import { createImageProvider } from "./image-provider";
import { createMessageChannel, maxFrameBytes } from "./protocol.js";
import { credential } from "./credentials";
import { cliAuth, cliModels, cliPath, discoverCliModels, runCli } from "./cli";

const catalog = PROVIDER_MODELS as Record<string, string[]>;
const littleEndian = endianness() === "LE";
const jobs = new Map<string, AbortController>();
const targetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cloud"),
    provider: z.string(),
    model: z.string(),
  }),
  z.object({
    kind: z.literal("cli"),
    provider: z.enum(["claude_code", "codex"]),
    model: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/)
      .optional(),
  }),
]);
const planSchema = z
  .object({
    prompt: z.string(),
    systemPrompt: z.string().optional(),
    outputSchema: z.record(z.unknown()),
    maxTokens: z.number().int().positive().optional(),
    temperature: z.number().finite().optional(),
    webSearch: z.boolean().optional(),
    expectsMediaOutput: z
      .object({
        image: z.boolean().optional(),
        audio: z.boolean().optional(),
        music: z.boolean().optional(),
        voice: z.boolean().optional(),
        video: z.boolean().optional(),
      })
      .strict()
      .optional(),
    media: z
      .array(
        z
          .object({
            type: z.enum(["audio", "image", "video"]),
            format: z.literal("base64"),
            mimeType: z.string().max(128),
            data: z.string(),
            audioKind: z.enum(["audio", "music", "voice"]).optional(),
            fieldName: z.string().optional(),
          })
          .strict()
      )
      .optional(),
    lyrics: z.string().optional(),
    voice: z.string().optional(),
    extractionModel: z.string().optional(),
  })
  .strict();

function send(message: object) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > maxFrameBytes) throw new Error("TOO_LARGE");
  const frame = Buffer.allocUnsafe(body.length + 4);
  const header = new DataView(frame.buffer, frame.byteOffset, 4);
  header.setUint32(0, body.length, littleEndian);
  body.copy(frame, 4);
  process.stdout.write(frame);
}

const channel = createMessageChannel(
  send,
  (message: Record<string, unknown>) => {
    if (typeof message.id !== "string" || message.id.length > 100)
      throw new Error("BAD_MESSAGE");
    const id = message.id;
    if (message.type === "cancel") {
      jobs.get(id)?.abort();
      return;
    }
    void handle(message)
      .then(reply => {
        channel.send({ ...reply, v: 1, id });
      })
      .catch(error => {
        const allowed = [
          "UNSUPPORTED",
          "TOO_LARGE",
          "DISCONNECTED",
          "SECURE_STORAGE_UNAVAILABLE",
          "BAD_KEY",
        ];
        channel.send({
          v: 1,
          id,
          type: "error",
          code: allowed.includes(error.message)
            ? error.message
            : "PROVIDER_FAILED",
        });
      });
  }
);

async function handle(message: Record<string, unknown>) {
  if (message.type === "health")
    return { type: "health", bridgeVersion: "0.1.0", versions: [1] };
  if (message.type === "listProviders") {
    const cloud = await Promise.all(
      Object.entries(catalog).map(async ([provider, models]) => ({
        kind: "cloud",
        provider,
        models,
        available: models.length > 0,
        keyPresent: await credential(provider as LlmProvider, "get").then(
          Boolean,
          () => null
        ),
      }))
    );
    const cli = await Promise.all(
      (Object.keys(cliModels) as (keyof typeof cliModels)[]).map(
        async provider => ({
          kind: "cli",
          provider,
          models: await discoverCliModels(provider).catch(
            () => cliModels[provider]
          ),
          available: Boolean(cliPath(provider)),
          auth: await cliAuth(provider),
        })
      )
    );
    return { type: "providers", providers: [...cloud, ...cli] };
  }
  if (message.type === "setKey" || message.type === "removeKey") {
    const provider = z.string().parse(message.provider) as LlmProvider;
    const secret =
      message.type === "setKey" ? z.string().parse(message.secret) : undefined;
    await credential(provider, secret !== undefined ? "set" : "remove", secret);
    return { type: "key", stored: secret !== undefined };
  }
  if (message.type !== "execute" || jobs.size >= 4)
    throw new Error("UNSUPPORTED");
  const id = message.id as string;
  if (jobs.has(id)) throw new Error("BAD_MESSAGE");
  const target = targetSchema.parse(message.target);
  const parsed = planSchema.safeParse(message.plan);
  if (!parsed.success) throw new Error("UNSUPPORTED");
  const timeout = z.number().int().min(1).max(900_000).parse(message.timeoutMs);
  const controller = new AbortController();
  jobs.set(id, controller);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const plan = parsed.data as LLMRequest;
    if (target.kind === "cli") {
      return {
        type: "result",
        ...(await runCli(
          target.provider,
          target.model,
          plan,
          controller.signal
        )),
      };
    }
    if (
      !Object.hasOwn(catalog, target.provider) ||
      !catalog[target.provider].includes(target.model)
    ) {
      throw new Error("UNSUPPORTED");
    }
    const apiKey = await credential(target.provider as LlmProvider, "get");
    if (!apiKey) throw new Error("PROVIDER_FAILED");
    const child = Bun.spawn(
      [process.execPath, import.meta.path, "--cloud-worker"],
      {
        stdin: new Blob([
          JSON.stringify({
            provider: target.provider,
            apiKey,
            timeout,
            request: {
              ...plan,
              model: target.model,
              outputMediaFormat: "base64",
              extractionApiKey: plan.extractionModel ? apiKey : undefined,
            },
          }),
        ]),
        stdout: "pipe",
        stderr: "ignore",
        signal: controller.signal,
      }
    );
    const reader = child.stdout.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let result: Awaited<
      ReturnType<ReturnType<typeof createImageProvider>["generate"]>
    >;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 64 * 1024 * 1024) throw new Error("TOO_LARGE");
        chunks.push(value);
      }
      if ((await child.exited) !== 0) throw new Error("PROVIDER_FAILED");
      result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } finally {
      if (child.exitCode === null) child.kill();
      reader.releaseLock();
      await child.exited;
    }
    if (controller.signal.aborted) throw new Error("DISCONNECTED");
    return {
      type: "result",
      content: result.content ?? null,
      generatedMedia: result.generatedMedia,
      finishReason: result.finishReason,
      usage: {
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
        cachedInputTokens: result.usage.cachedInputTokens,
      },
    };
  } finally {
    clearTimeout(timer);
    jobs.delete(id);
  }
}

if (process.argv[2] === "--cloud-worker") {
  const { provider, apiKey, timeout, request } = JSON.parse(
    await Bun.stdin.text()
  );
  // Provider diagnostics are isolated from the worker's JSON output.
  console.log = console.warn = console.info = () => {};
  const result = await createImageProvider(provider, {
    apiKey,
    timeoutMs: timeout,
  }).generate(request);
  process.stdout.write(
    JSON.stringify({
      content: result.content ?? null,
      generatedMedia: result.generatedMedia,
      finishReason: result.finishReason,
      usage: result.usage,
    })
  );
} else {
  let buffer = Buffer.alloc(0);
  try {
    for await (const block of Bun.stdin.stream()) {
      buffer = Buffer.concat([buffer, block]);
      while (buffer.length >= 4) {
        const length = new DataView(
          buffer.buffer,
          buffer.byteOffset,
          4
        ).getUint32(0, littleEndian);
        if (!length || length > maxFrameBytes) throw new Error("BAD_FRAME");
        if (buffer.length < length + 4) break;
        channel.receive(
          JSON.parse(buffer.subarray(4, length + 4).toString("utf8"))
        );
        buffer = buffer.subarray(length + 4);
      }
    }
  } catch {
    process.stderr.write("ShapeShyft bridge received an invalid frame\n");
    process.exitCode = 1;
  } finally {
    for (const job of jobs.values()) job.abort();
  }
}
