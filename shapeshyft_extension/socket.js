import {
  createMessageChannel,
  protocolVersion,
} from "../shapeshyft_bridge/protocol.js";

export function createExtensionSocket(url, execute) {
  let current;

  function disconnect() {
    current?.end();
  }

  async function token(target) {
    if (
      current &&
      Date.now() < current.deadline &&
      current.ws.readyState <= WebSocket.OPEN
    ) {
      return current.registration;
    }
    disconnect();
    const ws = new WebSocket(url);
    const session = { ws, deadline: Date.now() + 10_000 };
    current = session;
    session.registration = new Promise((resolve, reject) => {
      const jobs = new Map();
      let timer;
      let idleDeadline = Infinity;
      let heartbeatDeadline = Date.now() + 10_000;
      let registered = false;
      let ended = false;

      session.end = () => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        if (current === session) current = undefined;
        for (const job of jobs.values()) job.abort();
        jobs.clear();
        reject(new Error("SOCKET_UNAVAILABLE"));
        ws.close();
      };

      function watchdog() {
        clearTimeout(timer);
        session.deadline = Math.min(heartbeatDeadline, idleDeadline);
        timer = setTimeout(
          session.end,
          Math.max(0, session.deadline - Date.now())
        );
      }

      function send(message) {
        if (ended || ws.readyState !== WebSocket.OPEN)
          throw new Error("DISCONNECTED");
        ws.send(JSON.stringify(message));
      }

      const channel = createMessageChannel(send, message => {
        if (
          !registered &&
          message.type === "registered" &&
          typeof message.token === "string" &&
          /^[A-Za-z0-9_-]{43}$/.test(message.token)
        ) {
          registered = true;
          idleDeadline = Date.now() + 300_000;
          heartbeatDeadline = Date.now() + 60_000;
          watchdog();
          resolve(message.token);
          return;
        }
        if (!registered || typeof message.id !== "string")
          throw new Error("BAD_MESSAGE");
        if (message.type === "cancel") return jobs.get(message.id)?.abort();
        if (
          message.type !== "execute" ||
          jobs.has(message.id) ||
          jobs.size >= 4 ||
          !Number.isInteger(message.timeoutMs) ||
          message.timeoutMs < 1 ||
          message.timeoutMs > 900_000
        )
          throw new Error("BAD_MESSAGE");

        idleDeadline = Infinity;
        watchdog();
        const controller = new AbortController();
        jobs.set(message.id, controller);
        const deadline = setTimeout(
          () => controller.abort(),
          message.timeoutMs
        );
        Promise.resolve()
          .then(() => execute(message, target, controller.signal))
          .then(result => {
            if (!controller.signal.aborted) {
              channel.send({ ...result, v: protocolVersion, id: message.id });
            }
          })
          .catch(error => {
            if (!controller.signal.aborted) {
              try {
                channel.send({
                  v: protocolVersion,
                  type: "error",
                  id: message.id,
                  code: error.message,
                });
              } catch {
                session.end();
              }
            }
          })
          .finally(() => {
            clearTimeout(deadline);
            jobs.delete(message.id);
            if (!ended && !jobs.size) {
              idleDeadline = Date.now() + 300_000;
              watchdog();
            }
          });
      });
      watchdog();
      ws.onopen = () => {
        try {
          channel.send({ v: protocolVersion, type: "hello", target });
        } catch {
          session.end();
        }
      };
      ws.onerror = ws.onclose = session.end;
      ws.onmessage = ({ data }) => {
        if (current !== session) return;
        try {
          if (registered && data === "ping") {
            ws.send("pong");
            heartbeatDeadline = Date.now() + 60_000;
            watchdog();
          } else channel.receive(JSON.parse(data));
        } catch {
          session.end();
        }
      };
    });
    return session.registration;
  }
  return { token, disconnect };
}
