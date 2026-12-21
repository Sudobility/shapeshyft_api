import { test, expect } from "bun:test";
import { extensionSockets } from "../src/extension-sockets";

test("registers approved origins and dispatches correlated jobs over real sockets", async () => {
  const id = "a".repeat(32);
  const origin = "chrome-extension://" + id;
  let time = 0;
  const sockets = extensionSockets(id, () => time);
  let onServerClose: (() => void) | undefined;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    websocket: {
      ...sockets.websocket,
      close(ws) {
        sockets.websocket.close(ws);
        onServerClose?.();
      },
    },
    fetch(req, server) {
      const result = sockets.handle(req, server);
      return result === null ? new Response("normal") : result;
    },
  });
  const url = new URL("/api/v1/extension/socket", server.url);
  async function register() {
    const ws = new WebSocket(url.href.replace("http:", "ws:"), {
      headers: { Origin: origin },
    });
    const token = await new Promise<string>((resolve, reject) => {
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            v: 1,
            type: "hello",
            target: { kind: "cloud", provider: "openai", model: "gpt-4o-mini" },
          })
        );
      ws.onmessage = event => resolve(JSON.parse(event.data).token);
      ws.onerror = reject;
    });
    return { ws, token };
  }
  try {
    for (const value of [
      "",
      "null",
      origin + ".example.org",
      "chrome-extension://" + "b".repeat(32),
    ]) {
      expect(
        (await fetch(url, { headers: value ? { Origin: value } : {} })).status
      ).toBe(403);
    }
    expect(sockets.resolve("made-up")).toBeUndefined();
    const first = await register();
    const second = await register();
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.token).not.toBe(first.token);
    const session = sockets.resolve(first.token)!;
    first.ws.onmessage = event => {
      const job = JSON.parse(event.data);
      expect(job.type).toBe("execute");
      expect(job.plan.prompt).toBe("Extract the product");
      first.ws.send(
        JSON.stringify({
          v: 1,
          type: "result",
          id: job.id,
          content: { product: "Tea" },
        })
      );
    };
    const result = await session.execute(
      {
        prompt: "Extract the product",
        outputSchema: { type: "object" },
      },
      { signal: new AbortController().signal, timeoutMs: 1_000 }
    );
    expect(result.content).toEqual({ product: "Tea" });
    await new Promise<void>(resolve => {
      onServerClose = resolve;
      first.ws.close();
    });
    expect(sockets.resolve(first.token)).toBeUndefined();
    expect(sockets.resolve(second.token)).toBeDefined();
    time = 60_000;
    expect(sockets.resolve(second.token)).toBeUndefined();
  } finally {
    server.stop(true);
  }
});

test("missing configuration fails closed and malformed IDs are rejected", () => {
  expect(() => extensionSockets("invalid")).toThrow();
  const request = new Request("https://example.com/api/v1/extension/socket", {
    headers: { Origin: "chrome-extension://" + "a".repeat(32) },
  });
  expect(extensionSockets().handle(request, {} as never)?.status).toBe(403);
});

test("pongs do not extend the five-minute idle window", () => {
  let time = 0;
  const sockets = extensionSockets("a".repeat(32), () => time);
  let closed = false;
  const ws = {
    data: { lastPong: 0, idleSince: 0, jobs: new Map() },
    readyState: 1,
    send() {
      return 1;
    },
    close() {
      closed = true;
    },
  } as unknown as Parameters<typeof sockets.websocket.open>[0];
  sockets.websocket.open(ws);
  try {
    sockets.websocket.message(
      ws,
      JSON.stringify({
        v: 1,
        type: "hello",
        target: { kind: "cli", provider: "codex" },
      })
    );
    for (time = 20_000; time < 300_000; time += 20_000)
      sockets.websocket.message(ws, "pong");
    time = 299_999;
    sockets.websocket.message(ws, "pong");
    expect(closed).toBe(false);
    time++;
    sockets.websocket.message(ws, "pong");
    expect(closed).toBe(true);
  } finally {
    sockets.websocket.close(ws);
  }
});
