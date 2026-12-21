import { extensionId } from "./release.js";

export async function retrieveShapeshyftExtensionToken() {
  const runtime = globalThis.chrome?.runtime;
  if (!runtime?.connect || !extensionId) return undefined;
  return new Promise((resolve, reject) => {
    let port;
    let timer;
    let settled = false;
    let acknowledged = false;

    function finish(error, token) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      port?.disconnect();
      if (error) reject(Object.assign(new Error(error), { code: error }));
      else resolve(token);
    }

    try {
      port = runtime.connect(extensionId, { name: "shapeshyft-execution-v1" });
      port.onDisconnect.addListener(() => {
        const message = runtime.lastError?.message ?? "";
        if (!acknowledged && message.includes("Receiving end does not exist"))
          finish();
        else finish("UNAVAILABLE");
      });
      port.onMessage.addListener(message => {
        if (message?.v !== 1) return finish("INCOMPATIBLE");
        if (message.type === "ack" && !acknowledged) {
          acknowledged = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish("TIMEOUT"), 120_000);
          return;
        }
        if (!acknowledged) return finish("BAD_REPLY");
        if (message.type === "api") return finish();
        if (
          message.type === "token" &&
          /^[A-Za-z0-9_-]{43}$/.test(message.token)
        ) {
          return finish(undefined, message.token);
        }
        finish(
          message.type === "error" && typeof message.code === "string"
            ? message.code
            : "BAD_REPLY"
        );
      });
      timer = setTimeout(() => finish("TIMEOUT"), 5_000);
      port.postMessage({ v: 1, type: "getToken" });
    } catch {
      finish("UNAVAILABLE");
    }
  });
}
