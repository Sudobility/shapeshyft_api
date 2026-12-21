import { getProviderById } from "@sudobility/shapeshyft_engine";
import type { LlmProvider } from "@sudobility/shapeshyft_engine/types";

const service = "ai.shapeshyft.bridge";

export async function credential(
  provider: LlmProvider,
  action: "get" | "remove" | "set",
  secret?: string
) {
  if (!getProviderById(provider)) throw new Error("UNSUPPORTED");
  if (
    action === "set" &&
    (!secret || secret.length > 8192 || /[\0\r\n]/.test(secret))
  ) {
    throw new Error("BAD_KEY");
  }
  if (process.platform === "linux") {
    if (!Bun.which("secret-tool"))
      throw new Error("SECURE_STORAGE_UNAVAILABLE");
    const attrs = ["service", service, "provider", provider];
    const args =
      action === "set"
        ? ["store", "--label=ShapeShyft " + provider, ...attrs]
        : [action === "get" ? "lookup" : "clear", ...attrs];
    const process = Bun.spawn(["secret-tool", ...args], {
      cwd: "/",
      stdin: action === "set" ? new Blob([secret!]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => process.kill(), 5000);
    try {
      const [output, diagnostic, code] = await Promise.all([
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
        process.exited,
      ]);
      if (code && (action === "set" || diagnostic || code !== 1))
        throw new Error("SECURE_STORAGE_UNAVAILABLE");
      if (action === "get") return output.replace(/\r?\n$/, "") || null;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  const { AsyncEntry } = await import("@napi-rs/keyring");
  const entry = new AsyncEntry(service, provider);
  if (action === "get") return entry.getPassword();
  if (action === "remove") await entry.deletePassword();
  else await entry.setPassword(secret!);
  return null;
}
