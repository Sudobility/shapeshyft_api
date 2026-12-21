import { afterEach, expect, test, vi } from "vitest";

vi.mock("../../shapeshyft_sdk/release.js", () => ({
  extensionId: "a".repeat(32),
}));
import { retrieveShapeshyftExtensionToken } from "../../shapeshyft_sdk/index.js";

afterEach(() => vi.unstubAllGlobals());

function mockPort(messages: unknown[], disconnectMessage?: string) {
  let receive: (value: unknown) => void;
  let handleDisconnect: () => void;
  const runtime = {
    lastError: disconnectMessage ? { message: disconnectMessage } : undefined,
    connect: vi.fn(() => port),
  };
  const port = {
    onMessage: {
      addListener(callback: typeof receive) {
        receive = callback;
      },
    },
    onDisconnect: {
      addListener(callback: typeof handleDisconnect) {
        handleDisconnect = callback;
      },
    },
    disconnect: vi.fn(),
    postMessage: vi.fn(() => {
      for (const message of messages) receive(message);
      if (disconnectMessage) handleDisconnect();
    }),
  };
  vi.stubGlobal("chrome", { runtime });
  return port;
}

test("returns undefined when Chrome messaging is unavailable", async () => {
  vi.stubGlobal("chrome", undefined);
  await expect(retrieveShapeshyftExtensionToken()).resolves.toBeUndefined();
});

test("uses hosted routing on explicit API replies and missing receivers", async () => {
  mockPort([
    { v: 1, type: "ack" },
    { v: 1, type: "api" },
  ]);
  await expect(retrieveShapeshyftExtensionToken()).resolves.toBeUndefined();
  mockPort([], "Could not establish connection. Receiving end does not exist.");
  await expect(retrieveShapeshyftExtensionToken()).resolves.toBeUndefined();
});

test("accepts a registration token without sending project data", async () => {
  const token = "a".repeat(43);
  const port = mockPort([
    { v: 1, type: "ack" },
    { v: 1, type: "token", token },
  ]);
  await expect(retrieveShapeshyftExtensionToken()).resolves.toBe(token);
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
    v: 1,
    type: "getToken",
  });
  expect(port.disconnect).toHaveBeenCalledOnce();
});

test("rejects disconnects after acknowledgement instead of choosing hosted routing", async () => {
  mockPort([{ v: 1, type: "ack" }], "Receiving end does not exist.");
  await expect(retrieveShapeshyftExtensionToken()).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
});
