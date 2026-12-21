import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const outdir = resolve(root, "dist");
const socketUrl = process.env.SHAPESHYFT_EXTENSION_SOCKET_URL;
const extensionId = process.env.SHAPESHYFT_EXTENSION_ID;
if (extensionId && !/^[a-p]{32}$/.test(extensionId))
  throw new Error("Invalid Chrome extension ID");
if (socketUrl) {
  const url = new URL(socketUrl);
  if (
    url.protocol !== "wss:" &&
    !(url.protocol === "ws:" && url.hostname === "127.0.0.1")
  ) {
    throw new Error("Use WSS or a loopback development socket");
  }
}
const result = await Bun.build({
  entrypoints: ["background.js", "settings.js", "consent.js"].map(file =>
    resolve(root, file)
  ),
  target: "browser",
  outdir,
  plugins: socketUrl
    ? [
        {
          name: "socket-url",
          setup(build) {
            build.onLoad(
              { filter: /shapeshyft_extension\/release\.js$/ },
              () => ({
                contents:
                  "export const socketUrl = " + JSON.stringify(socketUrl),
                loader: "js",
              })
            );
          },
        },
      ]
    : [],
});
if (!result.success) throw new AggregateError(result.logs);
for (const file of ["settings.html", "consent.html", "style.css"]) {
  await copyFile(resolve(root, file), resolve(outdir, file));
}
const manifest = JSON.parse(
  await readFile(resolve(root, "manifest.json"), "utf8")
);
if (process.env.SHAPESHYFT_EXTENSION_DEV === "1") {
  manifest.externally_connectable.matches.push(
    "http://localhost/*",
    "http://127.0.0.1/*"
  );
}
await writeFile(
  resolve(outdir, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n"
);

if (extensionId) {
  const sdk = resolve(root, "../shapeshyft_sdk");
  const sdkDist = resolve(sdk, "dist");
  await mkdir(sdkDist, { recursive: true });
  for (const file of ["package.json", "index.js", "index.d.ts"])
    await copyFile(resolve(sdk, file), resolve(sdkDist, file));
  await writeFile(
    resolve(sdkDist, "release.js"),
    "export const extensionId = " + JSON.stringify(extensionId) + "\n"
  );
}
