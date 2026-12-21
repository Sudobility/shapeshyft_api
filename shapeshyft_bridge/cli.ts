import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LLMRequest } from "@sudobility/shapeshyft_engine";

export const cliModels = {
  claude_code: ["sonnet", "opus", "haiku"],
  codex: ["gpt-5.4", "gpt-5.3-codex"],
};
export type CliId = keyof typeof cliModels;

export function cliPath(provider: CliId) {
  const executable = provider === "codex" ? "codex" : "claude";
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const search = [
    process.env.PATH,
    join(home, ".local", "bin"),
    join(home, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    process.env.APPDATA && join(process.env.APPDATA, "npm"),
  ];
  return Bun.which(executable, {
    PATH: search.filter(Boolean).join(process.platform === "win32" ? ";" : ":"),
  });
}

export async function runCli(
  provider: CliId,
  model: string | undefined,
  plan: LLMRequest,
  signal: AbortSignal
) {
  if (
    plan.media?.length ||
    Object.values(plan.expectsMediaOutput ?? {}).some(Boolean) ||
    plan.webSearch ||
    plan.temperature !== undefined
  )
    throw new Error("UNSUPPORTED");
  const binary = cliPath(provider);
  if (!binary) throw new Error("PROVIDER_FAILED");
  const cwd = await mkdtemp(join(tmpdir(), "shapeshyft-"));
  try {
    const schema = join(cwd, "schema.json");
    const output = join(cwd, "output.json");
    await writeFile(schema, JSON.stringify(plan.outputSchema), { mode: 0o600 });
    const args =
      provider === "claude_code"
        ? [
            "-p",
            "--output-format",
            "json",
            "--json-schema",
            JSON.stringify(plan.outputSchema),
            "--tools",
            "",
            "--strict-mcp-config",
            "--no-session-persistence",
          ]
        : [
            "exec",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--output-schema",
            schema,
            "--output-last-message",
            output,
            "-c",
            'web_search="disabled"',
          ];
    if (model) args.push("--model", model);
    if (provider === "codex") args.push("-");
    const env = cliEnvironment();
    const prompt = [plan.systemPrompt, plan.prompt]
      .filter(Boolean)
      .join("\n\n");
    if (signal.aborted) throw new Error("DISCONNECTED");
    // The CLIs do not expose a portable strict generation ceiling. Enforce a
    // bounded capture and fail explicitly when the request requires one.
    if (plan.maxTokens !== undefined) throw new Error("UNSUPPORTED");
    if ((await cliAuth(provider)) !== "subscription" || signal.aborted) {
      throw new Error("PROVIDER_FAILED");
    }
    const child = Bun.spawn([binary, ...args], {
      cwd,
      env,
      signal,
      stdin: new Blob([prompt]),
      stdout: "pipe",
      stderr: "ignore",
    });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = "";
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4 * 1024 * 1024) throw new Error("TOO_LARGE");
        stdout += decoder.decode(value, { stream: true });
      }
      stdout += decoder.decode();
      if ((await child.exited) !== 0) throw new Error("PROVIDER_FAILED");
      if (provider === "codex") {
        return { content: JSON.parse(await readFile(output, "utf8")) };
      }
      const reply = JSON.parse(stdout);
      if (reply.is_error || reply.structured_output === undefined)
        throw new Error("PROVIDER_FAILED");
      const input = reply.usage?.input_tokens;
      const out = reply.usage?.output_tokens;
      return {
        content: reply.structured_output,
        ...(Number.isSafeInteger(input) &&
        input >= 0 &&
        Number.isSafeInteger(out) &&
        out >= 0
          ? { usage: { promptTokens: input, completionTokens: out } }
          : {}),
      };
    } finally {
      if (child.exitCode === null) child.kill();
      reader.releaseLock();
      await child.exited;
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function cliEnvironment() {
  const allowed = new Set([
    "HOME",
    "USERPROFILE",
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ]);
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      allowed.has(name.toUpperCase())
    )
  );
}

export async function cliAuth(
  provider: CliId
): Promise<"subscription" | "unavailable" | "unknown"> {
  const path = cliPath(provider);
  if (!path) return "unavailable";
  try {
    const process = Bun.spawn(
      [
        path,
        ...(provider === "codex"
          ? ["login", "status"]
          : ["auth", "status", "--json"]),
      ],
      {
        env: cliEnvironment(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        signal: AbortSignal.timeout(3000),
      }
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
      process.exited,
    ]);
    if (code !== 0) return "unavailable";
    if (provider === "codex") {
      return /Logged in using ChatGPT/i.test(stdout + stderr)
        ? "subscription"
        : "unknown";
    }
    return JSON.parse(stdout).authMethod === "claude.ai"
      ? "subscription"
      : "unknown";
  } catch {
    return "unknown";
  }
}

export async function discoverCliModels(provider: CliId): Promise<string[]> {
  const path = cliPath(provider);
  if (!path || provider !== "codex") return cliModels[provider];
  const process = Bun.spawn([path, "app-server", "--listen", "stdio://"], {
    env: cliEnvironment(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    signal: AbortSignal.timeout(3000),
  });
  const write = (message: object) => {
    process.stdin.write(JSON.stringify(message) + "\n");
    process.stdin.flush();
  };
  try {
    write({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "shapeshyft_bridge", version: "0.1.0" } },
    });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const bytes of process.stdout) {
      buffer += decoder.decode(bytes, { stream: true });
      if (buffer.length > 256 * 1024) break;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (message.id === 1 && message.result) {
          write({ method: "initialized" });
          write({ id: 2, method: "model/list", params: { limit: 100 } });
        }
        if (message.id === 2 && Array.isArray(message.result?.data)) {
          const models = message.result.data
            .map((item: { model?: string }) => item.model)
            .filter(
              (model: unknown): model is string =>
                typeof model === "string" &&
                /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model)
            );
          if (models.length) return [...new Set<string>(models)];
        }
        if (message.error) return cliModels[provider];
      }
    }
  } catch {
    // Older builds can lack model/list or use an incompatible protocol.
  } finally {
    process.kill();
    await process.exited;
  }
  return cliModels[provider];
}
