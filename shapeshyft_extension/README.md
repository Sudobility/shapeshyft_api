# ShapeShyft Chrome extension

The extension uses the API for its default route and can run approved requests with a locally installed bridge. Websites keep their project API keys on their own backends.

## Development setup

1. Run `bun install --frozen-lockfile` from the API root.
2. Build the unpacked extension with `SHAPESHYFT_EXTENSION_DEV=1 SHAPESHYFT_EXTENSION_SOCKET_URL=ws://127.0.0.1:3000/api/v1/extension/socket bun shapeshyft_extension/build.js`. Load `shapeshyft_extension/dist` in Chrome and copy the ID.
3. Set `SHAPESHYFT_EXTENSION_ID` in the local API environment and start the API. Pass that same ID to the extension build to generate `shapeshyft_sdk/dist`. Use the same output directory to retain the unpacked ID. On a packaged release use the Chrome Web Store ID and the default WSS address.
4. Run `bun shapeshyft_bridge/install.ts EXTENSION_ID`. This registers the per-user Chrome host and compiles its launcher against this checkout's installed Bun and bridge dependencies. Leave the checkout in place. To remove the registration and launcher run `bun shapeshyft_bridge/install.ts --uninstall`. Provider keys can be removed from settings before uninstalling.
5. Open extension settings. Select a cloud provider and save its key, or select a CLI and sign in to its subscription in a terminal. Choose a model and save the extension route.

Linux requires a running Secret Service and `secret-tool`. macOS and Windows use the platform credential store. The native registration and bridge installation are separate from the Chrome extension.

## Integrate an application

Build the SDK with the extension ID. Import `retrieveShapeshyftExtensionToken()` from that build and invoke it before the app's backend request. On the backend, forward the value through `X-ShapeShyft-Extension-Token` only when defined. Continue using ordinary ShapeShyft project credentials. See the examples and routing decisions in [the architecture plan](plans/EXTENSION_BRIDGE_SDK.md).

The socket registry serves a single API process. Current media execution accepts inline inputs and returns inline results. URL media input and server-side output upload require further work. CLI mode requires a detectable subscription login and rejects requests that require unsupported controls such as a strict output token ceiling. Installer signing, platform validation and public distribution are release steps.
