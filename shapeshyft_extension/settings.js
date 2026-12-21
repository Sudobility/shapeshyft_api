const get = id => document.getElementById(id);
const status = get("status");
let providers = [];

async function request(type, fields) {
  const result = await chrome.runtime.sendMessage({ type, ...fields });
  if (!result?.ok) throw new Error(result?.code ?? "UNAVAILABLE");
  return result.value;
}

function renderModels(previous) {
  const provider = providers.find(
    item => item.provider === get("provider").value
  );
  const options = provider?.models.map(model => new Option(model, model)) ?? [];
  if (provider?.kind === "cli") options.unshift(new Option("CLI default", ""));
  get("model").replaceChildren(...options);
  if (options.some(option => option.value === previous))
    get("model").value = previous;
  get("model").disabled = !options.length;
  get("keys").hidden = provider?.kind !== "cloud";
}

async function refresh() {
  const settings = await request("settings");
  get("route").value = settings.route;
  const items = Object.entries(settings.grants).map(([origin, grant]) => {
    const item = document.createElement("li");
    item.append(origin + " (" + grant + ") ");
    const remove = document.createElement("button");
    remove.textContent = "Clear";
    remove.addEventListener(
      "click",
      () =>
        void perform(async () => {
          await request("revoke", { origin });
          await refresh();
        })
    );
    item.append(remove);
    return item;
  });
  get("sites").replaceChildren(...items);
  try {
    ({ providers } = await request("listProviders"));
    const options = providers.map(provider => {
      const state = provider.available
        ? provider.keyPresent
          ? " (key saved)"
          : ""
        : " (unavailable)";
      const option = new Option(provider.provider + state, provider.provider);
      option.disabled = !provider.available;
      return option;
    });
    get("provider").replaceChildren(...options);
    if (settings.target) get("provider").value = settings.target.provider;
    get("provider").disabled = false;
    renderModels(settings.target?.model);
  } catch {
    status.textContent =
      "Install or update the ShapeShyft Bridge to use local routing.";
  }
}

async function perform(action) {
  try {
    await action();
  } catch (error) {
    status.textContent = error.message;
  }
}

get("provider").addEventListener("change", () => renderModels());
get("settings").addEventListener("submit", event => {
  event.preventDefault();
  void perform(async () => {
    const route = get("route").value;
    const provider = providers.find(
      item => item.provider === get("provider").value && item.available
    );
    if (
      route === "extension" &&
      (!provider || (provider.kind === "cloud" && !get("model").value))
    ) {
      status.textContent =
        "Install the bridge and select a provider and model.";
      return;
    }
    await request("saveSettings", {
      route,
      target: provider
        ? {
            kind: provider.kind,
            provider: provider.provider,
            model: get("model").value || undefined,
          }
        : null,
    });
    status.textContent = "Settings saved.";
  });
});
for (const [button, type] of [
  ["save-key", "setKey"],
  ["remove-key", "removeKey"],
]) {
  get(button).addEventListener(
    "click",
    () =>
      void perform(async () => {
        const secret = type === "setKey" ? get("key").value : undefined;
        get("key").value = "";
        await request(type, { provider: get("provider").value, secret });
        await refresh();
      })
  );
}
void perform(refresh);
