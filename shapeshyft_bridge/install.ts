import { homedir, tmpdir } from "node:os";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { nativeHost } from "./protocol.js";

const extensionId = process.argv[2];
const remove = extensionId === "--uninstall";
if (!remove && !/^[a-p]{32}$/.test(extensionId ?? "")) {
  throw new Error("Pass the Chrome extension ID or --uninstall.");
}
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const home = homedir();
const config = windows
  ? join(process.env.LOCALAPPDATA ?? home, "ShapeShyft")
  : mac
    ? join(
        home,
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts"
      )
    : join(
        process.env.XDG_CONFIG_HOME ?? join(home, ".config"),
        "google-chrome",
        "NativeMessagingHosts"
      );
const installDir = windows
  ? config
  : join(home, ".local", "share", "shapeshyft", "bridge");
const binary = join(
  installDir,
  windows ? "shapeshyft-bridge.exe" : "shapeshyft-bridge"
);
const manifest = join(config, nativeHost + ".json");
const registry =
  "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\" + nativeHost;
if (remove) {
  if (windows)
    Bun.spawnSync(["reg.exe", "delete", registry, "/f"], {
      stdout: "ignore",
      stderr: "ignore",
    });
  await rm(manifest, { force: true });
  await rm(binary, { force: true });
} else {
  await mkdir(installDir, { recursive: true, mode: 0o700 });
  await mkdir(config, { recursive: true });
  const launchDir = await mkdtemp(join(tmpdir(), "shapeshyft-launcher-"));
  try {
    const entry = join(launchDir, "launch.ts");
    // Keep the platform's native sharp and keyring modules in the installed
    // checkout, where the ordinary Bun resolver can load them.
    const command = [process.execPath, resolve(import.meta.dir, "host.ts")];
    await writeFile(
      entry,
      `
      const child = Bun.spawn(${JSON.stringify(command)}, {
        stdin: "inherit", stdout: "inherit", stderr: "inherit",
      });
      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        process.on(signal, () => child.kill());
      }
      process.exitCode = await child.exited;
    `
    );
    const build = Bun.spawnSync(
      [process.execPath, "build", entry, "--compile", "--outfile", binary],
      { stdout: "inherit", stderr: "inherit" }
    );
    if (build.exitCode !== 0) throw new Error("Bridge build failed");
  } finally {
    await rm(launchDir, { recursive: true, force: true });
  }
  if (!windows) await chmod(binary, 0o700);
  await writeFile(
    manifest,
    JSON.stringify(
      {
        name: nativeHost,
        description: "ShapeShyft native bridge",
        path: binary,
        type: "stdio",
        allowed_origins: ["chrome-extension://" + extensionId + "/"],
      },
      null,
      2
    ) + "\n",
    { mode: 0o600 }
  );
  if (windows) {
    const result = Bun.spawnSync([
      "reg.exe",
      "add",
      registry,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      manifest,
      "/f",
    ]);
    if (result.exitCode !== 0)
      throw new Error("Native host registration failed");
  }
  console.log("ShapeShyft bridge registered for " + extensionId);
}
