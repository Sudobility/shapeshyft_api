import {
  createMessageChannel,
  nativeHost,
} from "../shapeshyft_bridge/protocol.js";

let connection;
function connect() {
  if (connection) return connection;
  const port = chrome.runtime.connectNative(nativeHost);
  const pending = new Map();
  const channel = createMessageChannel(
    message => port.postMessage(message),
    message => {
      pending.get(message.id)?.(
        message.type === "error" ? message.code : undefined,
        message
      );
    }
  );
  port.onMessage.addListener(message => {
    try {
      channel.receive(message);
    } catch {
      port.disconnect();
      reset();
    }
  });
  function reset() {
    void chrome.runtime.lastError;
    if (connection?.port === port) connection = undefined;
    for (const settle of pending.values()) settle("DISCONNECTED");
  }
  port.onDisconnect.addListener(reset);
  connection = { channel, port, pending };
  return connection;
}

export function closeBridge() {
  connection?.port.disconnect();
  // Chrome does not call onDisconnect on the side that explicitly disconnects.
  const old = connection;
  connection = undefined;
  if (old) for (const settle of old.pending.values()) settle("DISCONNECTED");
}

export function bridgeRequest(message, signal, timeoutMs = 10_000) {
  if (signal?.aborted) return Promise.reject(new Error("DISCONNECTED"));
  const { channel, pending } = connect();
  const id = message.id ?? crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function settle(error, reply) {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (error) reject(new Error(error));
      else resolve(reply);
    }
    function cancel() {
      settle("DISCONNECTED");
      try {
        channel.send({ v: 1, type: "cancel", id });
      } catch {
        closeBridge();
      }
    }
    const timer = setTimeout(cancel, timeoutMs);
    pending.set(id, settle);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      channel.send({ ...message, id, v: 1 });
    } catch (error) {
      settle(error.message);
    }
  });
}
