# Optional ShapeShyft execution over an on-demand WebSocket

## Where to start

1. [Build sequence and acceptance tests](IMPLEMENTATION.md) maps each change to a repository and a test.
2. [Protocol v1](PROTOCOL.md) defines the proposed interfaces and [example exchange](exchange.json).
3. [Current token behavior](TOKEN_TRUST.md) distinguishes working code from deferred safeguards.

This document records product behavior. Protocol details and engineering defaults are proposals until implemented. Paths starting with a repository name refer to that project's root. The extension prototype and these plans currently live under shapeshyft_api/shapeshyft_extension.

## Implementation status

The API dispatches authenticated endpoint requests to registered sockets. The browser SDK, extension and bridge are available from this checkout. See the [development setup](../README.md) for builds, registration and current limits. The protocol and checklist below also describe target behavior for release work. Per-site token isolation is deferred.

## Integration contract

The application backend remains the only holder of its ShapeShyft project key. It authenticates every ShapeShyft endpoint invocation as it does today. An optional extension token selects a live execution destination. It grants no access to ShapeShyft endpoints by itself. No ShapeShyft login is required in the extension.

Applications that do not support the extension need no SDK or changes. Applications that opt in add one frontend call and forward one optional field through their backend. The existing endpoint REST response remains the result. No browser callback or second application request is required.

### Frontend

The entire public API of shapeshyft_sdk is one asynchronous function.

```ts
export function retrieveShapeshyftExtensionToken(): Promise<string | undefined>;
```

Call it immediately before each backend operation that may invoke ShapeShyft. Do not cache the token in the application.

```ts
const extensionToken = await retrieveShapeshyftExtensionToken();
await fetch("/api/analyze", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ content, extensionToken }),
});
```

JSON serialization omits undefined. The SDK contains no REST client, provider selection, execution, account management or server API. Outside supported Chrome environments it resolves to undefined without accessing browser globals at import time.

### Application backend

Read the optional field separately from the endpoint input. Forward it only on the corresponding user's ShapeShyft calls. Suggested header name below. Keep the existing project authentication unchanged.

```ts
const headers = new Headers(existingShapeShyftHeaders);
if (extensionToken !== undefined) {
  headers.set("X-ShapeShyft-Extension-Token", extensionToken);
}
```

Validate the optional string before forwarding. Never serialize undefined as a header value. Avoid shared mutable headers, query strings and token logging. A backend can make several related calls with the token while the socket remains live. Do not store it for background jobs. A backend that has not opted in should ignore unsolicited extension tokens.

## Routing decisions

| Condition | SDK or API behavior |
| --- | --- |
| Extension absent, unsupported browser, global API mode | Resolve undefined. No socket. Use normal hosted inference. |
| Extension mode, first visit | Extension requests permission for the browser-verified website origin. |
| User denies website | Remember denial and resolve undefined. Use hosted inference. |
| Approved site, extension mode | Reuse a healthy socket or await registration of a new one. Return its routing token. |
| Bridge unavailable, connection fails or a known extension times out | Reject the token request. Do not silently switch billing paths. |
| API receives no token | Existing hosted execution, including existing authentication and billing. |
| API receives invalid, expired or disconnected token | Return a typed error. Never reinterpret a supplied token as absent. |
| Provider fails, capability unsupported, deadline exceeded or socket lost mid-call | Fail the invocation. Do not replay or charge for hosted inference. |

Proposed defaults: dismissing consent cancels the request. Revoke clears the origin's grant. An uncertain failure after contacting the extension is an error. Test missing-extension detection separately from an unresponsive installed extension. A frontend must not catch all SDK errors and turn them into undefined.

## End-to-end execution

1. Browser SDK requests a token using the stable Chrome extension ID and [external messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging). The service worker verifies the sender origin and top-level frame. Check global routing before site approval or bridge startup.
2. For an approved origin, verify bridge readiness and selected provider/model. Connect directly to the ShapeShyft API over WSS on demand. Share a single connection attempt across concurrent requests. Register protocol version and provider selection, including the model when specified. Wait for the server-issued token before resolving the SDK call.
3. Frontend sends the token to its own backend. The backend forwards it with the authenticated ShapeShyft REST request. The WebSocket and HTTP request may reach different instances.
4. ShapeShyft authenticates the project, enforces endpoint access, validates inputs and applies rate limits. Resolve the token before hosted credential lookup. Reuse the endpoint planner with the extension's selected model. No hosted provider key is needed for this path.
5. Send a versioned execution plan over the socket with a unique request ID, deadline, prompts, output schema, generation parameters, media, operation and search settings. Never include project keys, provider keys or server-only callbacks. No separate browser /prompt request is needed.
6. Extension forwards the plan to the installed bridge. Bridge runs the selected adapter and returns results or errors through the extension. Match replies to both socket and request ID. Support concurrent calls, out-of-order responses, cancellation and bounded media chunks.
7. Check the response envelope, correlate it with the pending job and record reported usage, and finish the original HTTP request in the existing response envelope. Do not post hosted inference charges. Reject duplicate, late, mismatched and oversized responses.

## Connection lifecycle

- No connection on installation, browser startup, unrelated browsing or API routing. Keep live state in memory. No background reconnect loop while idle.
- Use one socket and one opaque token per active extension instance. Permission is still per website. Approved sites can correlate the shared token while it lives. Separate tokens per site are deferred.
- Suggested minimum Chrome 116. Exchange application-level ping/pong every 20 seconds while connected, following [Chrome service worker guidance](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets). Each peer checks last inbound heartbeat or data and closes a stale connection after a proposed 60 seconds. Verify liveness after device sleep before returning a cached token.
- Keep heartbeat and business activity clocks separate. Start the five-minute idle clock at registration. Reset it on actual execution traffic, including completion. Token lookups and heartbeats never extend it. Do not expire a running job just because inference is quiet. Enforce separate operation deadlines and start the idle period again when the last job finishes.
- Both peers enforce idle expiry. After five idle minutes close the socket, cancel timers and invalidate all associated tokens. The next retrieval creates a new connection and fresh token. On disconnect, worker restart or API restart invalidate stale mappings and fail pending calls. Never replay an uncertain inference.
- Revoking a grant closes the shared socket and invalidates its token for all sites. Other approved sites retain their permission and reconnect on their next request. Switching to API mode closes the socket and invalidates all tokens. On provider/model change renew registration before serving new requests. Protect replacement connections from late close events on old sockets.
- Bound open unauthenticated connections, registration time, inflight work, queue length, bytes and duration. Handle HTTP client aborts by cancelling the corresponding bridge job. Use request IDs for diagnostics and redact bearer tokens, credentials and payloads.

## Trust boundaries

The token is a temporary bearer capability. The API must never expose an endpoint to a caller lacking the normal project credentials. A website approval is not proof that the forwarding backend belongs to that site. Project binding and extra confirmations are possible future protections. The first release has no such binding. Origin checks on browser messages alone cannot prevent replay of a copied token.

The application backend must treat the execution destination as user-controlled. A malicious client can substitute its own token and receive everything in the dispatched plan. Forward tokens only for requests whose prompts, endpoint instructions, attachments and enriched backend inputs are safe for that caller to see. Keep authorization, private data and consequential decisions server-side. Validate returned values as untrusted input. Schema validation does not prove that a model ran. All endpoint types are eligible without new project or endpoint flags. Applications retain control by choosing when to forward a token.

The optional field cannot enforce user billing preferences against a backend that drops it. Document that backend omission invokes hosted inference. Explicit denials also use the website-funded path. A supplied but unusable token always fails closed.

## Repository work

| Project | Deliverables |
| --- | --- |
| shapeshyft_sdk | Single frontend function, Chrome detection, messaging timeout/error handling and integration examples. No backend dependency. |
| shapeshyft_extension | Manifest V3 service worker, global route defaulting to API, global model picker, per-site approvals and revocation, socket lifecycle, bridge checks, credential setup UI and execution forwarding. No account UI. |
| shapeshyft_bridge | Versioned browser-safe protocol package consumed by the extension, separately installed native host, secure local credential storage, provider registry, CLI adapters, process cancellation and media transport. |
| shapeshyft_api | Wire the optional WebSocket endpoint and registry into src/index.ts and src/service.ts. Extract reusable provider logic from src/image-provider.ts and src/audio-provider.ts for local execution. |
| shapeshyft_service | Keep the Bun upgrade in shapeshyft_api. Add an optional dispatch adapter to service configuration. In src/routes/ai.ts separate project validation from hosted credential lookup, reuse planCall, dispatch extension jobs, check reply envelopes and separate accounting. Preserve normal GET/POST and /prompt behavior. |
| shapeshyft_engine | Portable plan and response schemas, shared model capabilities, search, media and provider adapters. Keep CLI process execution in the bridge. |

### Bridge and provider scope

Separate Chrome Web Store and native downloads. Detect missing or incompatible hosts and show install guidance. Ship macOS, Windows and Linux installers, updates and uninstall support. Restrict native messaging to the published extension ID. Use Keychain, Windows Credential Manager or Linux Secret Service. Fail explicitly if secure storage is unavailable. Keep credential changes exclusive to internal extension UI. Never disclose stored keys to websites.

Use the existing ShapeShyft catalog plus Claude Code and Codex. Discover CLI models where supported, fall back to curated lists, and offer CLI default. Use the official CLI's own login, fixed executable arguments, isolated working directories, restricted tools and bounded execution. No arbitrary commands or website-selected network destinations. Check [Codex authentication](https://developers.openai.com/codex/auth/), [Claude plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) and [Anthropic distribution conditions](https://code.claude.com/docs/en/legal-and-compliance) before promising subscription billing.

Cover structured text, multimodal inputs, transcription, speech, music, image/video generation and web search. Reject unsupported provider combinations before inference. Define URL and inline media handling without exposing local paths or server credentials. Chunk large transfers with bounds and cleanup because [Chrome limits native host replies to 1 MB](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).

## Delivery

Use the [implementation checklist](IMPLEMENTATION.md) in order. The first milestone proves the existing REST round trip with a fake local executor. Release scope includes all agreed endpoint types, the three desktop operating systems and separate installers.
