# Implementation checklist

**First milestone** — A normal authenticated POST reaches a fake extension over a real loopback WebSocket and returns the same HTTP envelope as hosted execution. Prove this before installing CLIs, building a popup or packaging executables. Use [protocol v1](PROTOCOL.md) and [the fixture](exchange.json) for both ends. A milestone is complete when its acceptance checks pass.

## 1. Define the shared contract

- [ ] In shapeshyft_engine add a portable ./execution subpath with the Target union, Plan, reply types, strict runtime codecs and frame size constants. Follow the existing ./core export layout. Publish declaration files. No Node APIs or provider SDK imports in that subpath.
- [ ] Keep CLI names separate from LlmProvider. Introduce a planner target with a cloud branch using the existing catalog and a CLI branch using a capability table. Start the CLI branch with structured text. Share input extraction, schema, prompt and ceiling logic. Split provider-specific validation out of planCall. Never treat an unknown CLI model as an unrestricted cloud model.
- [ ] Test round trips for every fixture frame. Feed the serializer an object containing sentinel extractionApiKey, entityId and endpointUrl fields. Assert no sentinel appears anywhere on the wire.
- [ ] Build engine first. Update service and API dependency versions or link local builds for integration testing. Verify import resolution before interpreting test failures. The SDK needs only the small external messaging contract.

## 2. Turn the prototype into a dispatcher

**shapeshyft_api** owns the Bun transport. **shapeshyft_service** owns the authenticated REST route. Keep the service free of Bun WebSocket types.

- [ ] Define the following optional adapter in service src/contracts.ts and pass it through src/context.ts. Types below refer to the shared protocol. The dispatcher must bind execution to the same session selected before planning.

```ts
interface ExtensionDispatcher {
  resolve(token: string): Promise<ExtensionSession | undefined>;
}
interface ExtensionSession {
  readonly target: Target;
  execute(plan: Plan, options: {
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<ExecutionResult>;
}
```

- [ ] Create exactly one extensionSockets instance in an API module imported by both src/index.ts and src/service.ts. Pass its dispatcher to createShapeshyftService. Keep the existing Bun upgrade wrapper. A duplicate registry would break every token lookup.
- [ ] In src/extension-sockets.ts change open → registered to open → hello → registered. Update extension socket.js in the same change. No token before valid registration. Cap unregistered sockets and clear their timers on close. Keep the exact configured Origin check.
- [ ] Store pending jobs per socket by server-generated ID. Install the entry, abort listener and deadline before sending execute. Validate the session is still open and current. On first terminal event delete the entry, clear timer and remove listener before settling the promise. Reject sends that cannot be queued. Bound buffered bytes. Never match by job ID alone across sockets.
- [ ] Close, abort and timeout must release resources and cancel the bridge job where possible. Ignore stale results. Both peers must replace their registration-only idle clocks with active job tracking. Hold idle expiry while jobs remain. On last completion, cancellation or failure set a new five-minute deadline. Keep heartbeat expiry independent. Test 299 and 300 seconds after completion, including a job longer than five minutes.
- [ ] Leave the temporary header guard in place until step 3 can fail closed. Test the dispatcher directly with a fake WebSocket peer. The current test expecting 503 is a prototype assertion to replace when the route takes ownership.

## 3. Integrate the authenticated route

In shapeshyft_service/src/routes/ai.ts retain the GET and POST paths. A missing header must take the existing code path unchanged.

1. Detect header presence, including empty strings. Extend validateAndGetContext with an extension invocation mode. Reuse entity, project key, endpoint, IP and input checks. Return before credential resolution, as the prompt override path already does. Reject simultaneous llm_provider or llm_model fields with 400. Keep /prompt an ordinary preview, with no extension dispatch.
2. After authentication reject empty or malformed tokens, unavailable adapter and missing session. Never reach the hosted credential non-null assertion on this branch. Resolve the target, apply checkRateLimit exactly once and use the existing planner with that target. Never debit a hosted account. Leave apps with hosted billing hooks on their existing path unless they explicitly configure compatible extension handling. Do not silently skip a required access hook.
3. Create Plan from plan.request before adding hosted extraction credentials, storage identifiers or provider configuration. Pass c.req.raw.signal to execute. Use a fake dispatcher to assert that invalid project credentials, denied endpoints, bad plans and exhausted rate limits never dispatch.
4. Map content to output and generatedMedia to generated_media. Measure latency at the API. Use the normal successResponse and errorResponse helpers. Preserve finish reason and truncation semantics. Record call count and analytics once through the existing service helpers. Skip hosted priceInvocation and hosted settlement. Use zero for estimated hosted cost. For absent CLI token counts, use zero in the required numeric fields and mark usage unavailable in internal request_metadata. Do not infer subscription costs.
5. Remove the temporary /api/v1/ai/ interception from the API wrapper only after installing the updated service. Verify service.app.request and real Bun HTTP requests both reach the authenticated route. Keep a regression test that a token with no dispatcher cannot invoke hosted inference.

**Acceptance** — Extend service tests/invoke-seam.db.test.ts, provider-override.db.test.ts and ip-allowlist.db.test.ts using the existing isolated test DB setup. Confirm hosted calls still resolve credentials and are priced. For the fixture, assert one dispatched job, zero hosted provider calls, an unchanged output envelope and no hosted settlement. Test cancellation, out-of-order completion, unknown tokens and cross-socket replies.

## 4. Build the browser and native boundary

The SDK, extension and bridge are separate projects. Develop the extension with a fake native host before the platform installers are ready.

- [ ] **shapeshyft_bridge** exports a browser-safe ./protocol module for native messages and a separate executable. Implement an echo host for health, listProviders and deterministic fixture execution. Include port teardown and cancellation tests. Distinguish host-not-installed from incompatible protocol.
- [ ] **shapeshyft_extension** bundles the prototype socket.js, a Manifest V3 module worker, consent window, popup and options page. Use storage and nativeMessaging permissions, external HTTPS matches and a separate localhost development manifest. Set minimum Chrome 116. Use the same release ID in SDK build config, API environment and installer config.
- [ ] Register onConnectExternal synchronously. Require a top-level tab, origin matching the sender URL and an allowed scheme. Accept getToken only. Keep setup, key management and native operations internal. Store global route (default api), target and an origin-to-decision map in chrome.storage.local. Never persist the socket token or cloud keys there.
- [ ] Acknowledge first, then read settings. Coalesce simultaneous consent requests by origin. Present the verified origin, quota implications and allow/deny choices in an extension-owned window. On dismissal reject without saving. On explicit denial save and return api. Recheck grant and settings revision after every asynchronous setup step before releasing a token.
- [ ] For approval, check bridge health and selected provider, share an in-flight connection, then forward the registration token. On settings changes, invalidate outstanding lookups and close the socket as specified in the overview. Never reuse a token across worker restarts.
- [ ] **shapeshyft_sdk** builds a dependency-light frontend module with one export. Test absence, denial, API mode, approval, cancellation, version mismatch and disconnect after acknowledgement. Do not use the SDK to transport prompts or provider keys.

**Acceptance** — Use two HTTPS origins in a browser test. A denied origin starts no socket. Approved tabs share a connection. Revoking one origin rotates the shared token, leaving other saved approvals intact. An unavailable bridge rejects without causing a backend request. An app with no SDK still performs its existing hosted call.

## 5. Replace the fake bridge with real adapters

| Work | Implementation and proof |
| --- | --- |
| Cloud | Instantiate engine createLLMProvider locally with the selected key. Reuse the catalog. Move portable pieces of API src/image-provider.ts and src/audio-provider.ts to a server-runtime engine export before importing them into the bridge. Keep existing API adapter tests green. |
| Claude Code | Use print mode, JSON output and JSON Schema arguments. Read structured_output after checking exit code and is_error. Fail on absent output. |
| Codex | Use exec with a private schema file and final-output file, read only the final JSON and clean the directory in finally. Test outside a Git checkout. Never parse progress logs as output. |
| Both CLIs | Use fixed executable and argv, prompt via stdin, private working directory, no inherited API-key override, minimum tools and no shell interpolation. Check installed version and flags. Omit model for CLI default. Cache discovery by CLI version with curated fallback. Fail on unsupported settings rather than dropping a required limit. Terminate child processes on cancellation. Verify auth mode without reading login secrets. |
| Media | Test each enabled input and output against a capable adapter. Pass extractionModel without a key for transcription, resolving the local key in the bridge. Exercise document handling supported by hosted endpoints, image, voice, music, video, transcription and search. Require explicit unsupported errors for incompatible combinations. |
| Storage | Existing OpenAI adapter can return base64 when URL upload is unavailable. Do not assume storage exists. Add a server-side upload adapter for URL mode and test returned URLs. Keep provider credentials and storage authority off the wire. Test the service's default 50 MiB HTTP ingress ceiling separately from socket limits. |

**Acceptance** — Test OS credential store unavailable, wrong key, expired login, missing binary, quota exhaustion, malformed output, missing chunk, oversized transfer and cancelled long job. No automatic hosted retries. Use fake providers in CI and explicit opt-in for live billable checks.

## 6. Release sequence

1. Run engine and service `bun run verify` in their own directories. Run DB suites only against the isolated test database. In the API run `bun run verify` and separately `bun test ./tests/extension-sockets.bun.ts`. Vitest does not discover the latter.
2. Verify the proxy preserves Origin, permits WSS upgrades and supports long HTTP inference deadlines. Start with one API process. A multi-worker deployment requires a token-to-owner directory with expiring leases and an authenticated request/reply channel. Test a backend request landing on a different process from the browser, node failure and rolling restarts before scaling. Browser affinity alone is insufficient.
3. Validate clean install, upgrade, removal and missing secure storage on macOS, Windows and Linux. Publish separate installers. Use the bridge's absolute binary path in its native host manifest. Test release extension ID consistency through the full path.
4. Enable registration only after compatible server and client builds are ready. Ship SDK integration last. Monitor active connections, pending jobs, timeouts, failed registrations and cleanup without logging tokens. To roll back, disable new extension lookups, drain active jobs and remove the allowed extension ID on restart. Keep rejecting outstanding token-bearing requests. Never drop their headers to force hosted retries.
