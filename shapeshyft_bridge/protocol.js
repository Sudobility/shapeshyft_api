export const protocolVersion = 1;
export const nativeHost = "ai.shapeshyft.bridge";
export const maxFrameBytes = 512 * 1024;
export const maxJobBytes = 64 * 1024 * 1024;
export const chunkBytes = 256 * 1024;

function encode64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function createMessageChannel(
  send,
  receive,
  acceptsChunk = _id => true
) {
  const utf8 = new TextEncoder();
  let pending;
  return {
    discard(id) {
      if (pending?.id === id) pending = undefined;
    },
    send(message) {
      const data = utf8.encode(JSON.stringify(message));
      if (data.length > maxJobBytes) throw new Error("TOO_LARGE");
      if (data.length <= maxFrameBytes) return send(message);
      if (typeof message.id !== "string") throw new Error("BAD_MESSAGE");
      for (let offset = 0; offset < data.length; offset += chunkBytes) {
        send({
          v: protocolVersion,
          type: "chunk",
          id: message.id,
          index: offset / chunkBytes,
          totalBytes: data.length,
          data: encode64(data.subarray(offset, offset + chunkBytes)),
        });
      }
    },
    receive(message) {
      if (message?.v !== protocolVersion || typeof message.type !== "string") {
        throw new Error("BAD_MESSAGE");
      }
      if (message.type !== "chunk") return receive(message);
      if (!acceptsChunk(message.id)) return;
      if (
        typeof message.id !== "string" ||
        message.id.length > 100 ||
        !Number.isInteger(message.totalBytes) ||
        message.totalBytes <= maxFrameBytes ||
        message.totalBytes > maxJobBytes ||
        typeof message.data !== "string" ||
        message.data.length > Math.ceil(chunkBytes / 3) * 4
      )
        throw new Error("BAD_CHUNK");
      if (message.index === 0 && !pending) {
        pending = {
          id: message.id,
          offset: 0,
          bytes: new Uint8Array(message.totalBytes),
        };
      }
      if (
        !pending ||
        pending.id !== message.id ||
        pending.bytes.length !== message.totalBytes ||
        message.index !== pending.offset / chunkBytes
      )
        throw new Error("BAD_CHUNK");
      const bytes = Uint8Array.from(atob(message.data), char =>
        char.charCodeAt(0)
      );
      if (
        bytes.length !==
        Math.min(chunkBytes, pending.bytes.length - pending.offset)
      ) {
        throw new Error("BAD_CHUNK");
      }
      pending.bytes.set(bytes, pending.offset);
      pending.offset += bytes.length;
      if (pending.offset === pending.bytes.length) {
        const assembled = pending;
        pending = undefined;
        const inner = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(assembled.bytes)
        );
        if (
          inner?.v !== protocolVersion ||
          inner.id !== assembled.id ||
          !["execute", "result"].includes(inner.type)
        )
          throw new Error("BAD_CHUNK");
        return receive(inner);
      }
    },
  };
}
