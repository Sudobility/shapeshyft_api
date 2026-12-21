# Extension socket trust and rollout

## Implemented

1. **Check the Chrome origin.** Configure SHAPESHYFT_EXTENSION_ID in the API environment with the published extension's 32 lowercase letters (a through p), without a scheme or slash. Restart the API. Missing configuration denies registration. Invalid configuration stops startup. The Bun entry point accepts an upgrade only at `/api/v1/extension/socket` with an exact Origin of `chrome-extension://<configured-id>`. Preserve the browser Origin through the TLS proxy. Never rewrite it to the expected value. Use an isolated development server for unpacked IDs.
2. **Issue tokens on the server.** After verifying the versioned hello message the API sends a JSON registration message with type `registered` and a token containing 32 random bytes encoded as base64url. One token belongs to one live socket in one API process. The internal extension helper in ../socket.js shares concurrent registrations. The application uses the optional X-ShapeShyft-Extension-Token header. Keep it out of logs and persistent storage. Never use it instead of normal project authentication.

Server text ping every 20 seconds, client text pong, 60-second liveness deadline and five-minute idle expiry. Heartbeats do not count as business traffic. An active job suspends idle expiry. Close and expiry remove the mapping. Reconnection obtains a fresh token. Process restart invalidates all tokens.

**Current boundary.** The endpoint authenticates the project and checks access before resolving the token. An unknown or expired token receives HTTP 400. A supplied token selects extension execution and failures never trigger hosted inference. The manifest and service worker load the socket helper for approved websites in extension mode.

A valid token means the API issued it to a connected client that presented the expected Origin. A custom client can supply that Origin. A copied token can be replayed while live. The check does not prove software identity, model execution or output accuracy. This design assumes cooperative users for personal inference. Consider accidental disclosure and third-party abuse even when users have no reason to falsify their own results.

## Deferred protections

| Proposal | Benefit and limit |
| --- | --- |
| 3. Per-website token isolation | Map a separate token per approved origin onto the shared socket. Revoke each independently and consider binding to a verified project before forwarding private data. |
| 4. Signed bridge distribution | Sign platform installers and updates. OS verification improves distribution integrity without proving the running software to the API. |
| 5. Native Messaging restrictions | Restrict the host manifest's allowed_origins to the release extension ID. Validate local messages and keep credentials away from website code. See [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). |
| 6. Server-side schema validation | Reject malformed results against the endpoint schema. Validate business rules separately because valid JSON can still be incorrect. |
| 7. Execution-source metadata | Record execution source, reported provider and model, and user-controlled trust level. Distinguish reported usage from billable hosted usage. |
| Installation identity | Device-held keys and challenge verification could recognize returning installations. First enrollment still needs a trust anchor. |
| Remote attestation | Evaluate for managed deployments only. [Chrome enterprise platform keys](https://developer.chrome.com/docs/extensions/reference/api/enterprise/platformKeys) require managed ChromeOS. |
| Endpoint opt-in | Optional future developer control for sensitive workflows. No allow_extension_execution flag in this scope. Backends can omit the token for sensitive calls. |

## Verification

Run from the API repository root.

- `bun test ./tests/extension-sockets.bun.ts` tests a loopback Bun listener, origin checks, server-issued tokens, disconnect, stale heartbeat and simulated idle expiry.
- `bun run test:unit` includes extension helper tests with a mocked browser WebSocket and clock.
- Before release, verify a real signed Chrome installation over WSS through the deployment proxy. Exercise sleep, extension reload and multiple server instances. The current registry requires a single API process.
