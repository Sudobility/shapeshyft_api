import { expect, test, vi } from "vitest";
import { createExtensionSocket } from "../../shapeshyft_extension/socket.js";

test("concurrent lookups share registration, answer pings and discard expired tokens", async () => {
  vi.useFakeTimers();
  const clients: MockSocket[] = [];
  class MockSocket {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      clients.push(this);
    }
    send = vi.fn();
    close = vi.fn();
    onmessage!: (event: { data: string }) => void;
    receive(data: string) {
      this.onmessage({ data });
    }
  }
  vi.stubGlobal("WebSocket", MockSocket);
  const socket = createExtensionSocket("ws://127.0.0.1", async () => ({}));
  try {
    const requests = [
      socket.token({ kind: "cli", provider: "codex" }),
      socket.token({ kind: "cli", provider: "codex" }),
    ];
    expect(clients.length).toBe(1);
    const first = clients[0];
    const token = "a".repeat(43);
    first.receive(JSON.stringify({ v: 1, type: "registered", token }));
    expect(await Promise.all(requests)).toEqual([token, token]);
    for (let i = 0; i < 14; i++) {
      vi.advanceTimersByTime(20000);
      first.receive("ping");
    }
    expect(first.send).toHaveBeenCalledWith("pong");
    expect(await socket.token({ kind: "cli", provider: "codex" })).toBe(token);
    vi.advanceTimersByTime(20000);
    expect(first.close).toHaveBeenCalled();
    const next = socket.token({ kind: "cli", provider: "codex" });
    expect(clients.length).toBe(2);
    clients[1].receive("invalid");
    await expect(next).rejects.toThrow();
  } finally {
    socket.disconnect();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
