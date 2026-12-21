import { bridgeRequest, closeBridge } from "./native.js";
import { createExtensionSocket } from "./socket.js";
import { socketUrl } from "./release.js";

const socket = createExtensionSocket(socketUrl, (job, target, signal) =>
  bridgeRequest({ ...job, target }, signal, job.timeoutMs)
);
const approvals = new Map();
const prompts = new Map();
let revision = 0;
let settingsWrites = Promise.resolve();

async function settings() {
  return chrome.storage.local.get({ route: "api", target: null, grants: {} });
}

function invalidate() {
  revision++;
  socket.disconnect();
  closeBridge();
}

async function consent(origin) {
  if (approvals.has(origin)) return approvals.get(origin);
  const id = crypto.randomUUID();
  let finish;
  const answer = new Promise(resolve => {
    finish = resolve;
  }).finally(() => {
    clearTimeout(timer);
    approvals.delete(origin);
    prompts.delete(id);
  });
  const timer = setTimeout(() => finish(null), 105_000);
  const prompt = { origin, finish, windowId: undefined };
  prompts.set(id, prompt);
  approvals.set(origin, answer);
  chrome.windows
    .create({
      url: chrome.runtime.getURL("consent.html#" + id),
      type: "popup",
      width: 460,
      height: 300,
    })
    .then(
      window => {
        prompt.windowId = window.id;
        if (!prompts.has(id))
          void chrome.windows.remove(window.id).catch(() => {});
      },
      () => finish(null)
    );
  return answer;
}

chrome.windows.onRemoved.addListener(id => {
  for (const prompt of prompts.values())
    if (prompt.windowId === id) prompt.finish(null);
});

function saveGrant(origin, decision) {
  const write = settingsWrites.then(async () => {
    const { grants } = await settings();
    if (decision === null) delete grants[origin];
    else grants[origin] = decision;
    await chrome.storage.local.set({ grants });
  });
  settingsWrites = write.catch(() => {});
  return write;
}

chrome.runtime.onConnectExternal.addListener(port => {
  const source = port.sender;
  let origin;
  try {
    origin = new URL(source?.url).origin;
  } catch {
    port.disconnect();
    return;
  }
  if (
    port.name !== "shapeshyft-execution-v1" ||
    source?.frameId !== 0 ||
    source.origin !== origin ||
    !source.tab ||
    !(
      /^https:\/\//.test(origin) ||
      /^(http:\/\/(?:localhost|127\.0\.0\.1))(?::[0-9]+)?$/.test(origin)
    )
  ) {
    port.disconnect();
    return;
  }
  let started = false;
  let disconnected = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });
  const send = message => {
    if (!disconnected) port.postMessage({ ...message, v: 1 });
  };
  port.onMessage.addListener(async message => {
    if (started) return;
    started = true;
    send({ type: "ack" });
    try {
      if (message?.v !== 1 || message.type !== "getToken")
        throw new Error("INCOMPATIBLE");
      let current = await settings();
      if (current.route === "api" || current.grants[origin] === "deny")
        return send({ type: "api" });
      if (!current.grants[origin]) {
        const answer = await consent(origin);
        if (!answer) throw new Error("CONSENT_CANCELLED");
        await saveGrant(origin, answer);
        current = await settings();
      }
      if (disconnected) return;
      if (current.route === "api" || current.grants[origin] === "deny")
        return send({ type: "api" });
      if (current.grants[origin] !== "allow")
        throw new Error("CONSENT_CANCELLED");
      if (!current.target) throw new Error("PROVIDER_REQUIRED");
      const expectedRevision = revision;
      try {
        await bridgeRequest({ type: "health", target: current.target });
      } catch {
        throw new Error("BRIDGE_UNAVAILABLE");
      }
      if (disconnected || expectedRevision !== revision)
        throw new Error("SETTINGS_CHANGED");
      const token = await socket.token(current.target);
      if (expectedRevision !== revision) throw new Error("SETTINGS_CHANGED");
      send({ type: "token", token });
    } catch (error) {
      send({ type: "error", code: error.message });
    }
  });
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (
    sender.id !== chrome.runtime.id ||
    !sender.url?.startsWith(chrome.runtime.getURL(""))
  )
    return;
  async function handle() {
    switch (message.type) {
      case "settings":
        return settings();
      case "saveSettings":
        invalidate();
        await chrome.storage.local.set({
          route: message.route,
          target: message.target,
        });
        return {};
      case "revoke":
        invalidate();
        await saveGrant(message.origin, null);
        return {};
      case "consentInfo":
        return { origin: prompts.get(message.id)?.origin };
      case "consent":
        prompts.get(message.id)?.finish(message.allow ? "allow" : "deny");
        return {};
      case "listProviders":
      case "setKey":
      case "removeKey":
        return bridgeRequest(message);
      default:
        throw new Error("BAD_MESSAGE");
    }
  }
  handle().then(
    value => reply({ ok: true, value }),
    error => reply({ ok: false, code: error.message })
  );
  return true;
});
