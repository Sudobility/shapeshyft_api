# Proposed extension protocol v1

[Example exchange](exchange.json) is a fixture for a previously approved origin with a ready bridge. It omits the ordinary project authorization header, application-specific frontend request and native forwarding. Tokens are synthetic. The from/to wrapper belongs only to the fixture. Send its message field. Both peers use v1. Token registration follows hello.

## Website and SDK

The SDK exports only `retrieveShapeshyftExtensionToken(): Promise<string | undefined>`. Use the published extension ID from build configuration. Use an unpacked ID only in development builds. Never accept an extension ID, API host, prompt or provider from page messages.

| Message | Handling |
| --- | --- |
| Page sends `{v:1,type:"getToken"}` | Check verified sender, global mode, then stored consent. Send one terminal reply. |
| `{v:1,type:"api"}` | Resolve undefined for API mode or explicit site denial. |
| `{v:1,type:"token",token}` | Resolve only a 43-character base64url string. |
| `{v:1,type:"error",code}` | Reject with an Error carrying code. Do not call the backend automatically. |

For an unsupported runtime or initial missing receiver, resolve undefined. Isolate Chrome's missing-receiver handling in one tested function. Browser messaging alone cannot always distinguish absent from installed but unreachable. After the extension acknowledges contact, a disconnect must reject. Use an external port with an immediate `{v:1,type:"ack"}` before consent and a single terminal reply. Start with a 5-second acknowledgement timeout and a 120-second overall limit. A timer expiry is not evidence of absence. Reject malformed replies, version mismatch, expired consent UI, bridge and socket failures. Suggested codes are UNAVAILABLE, BAD_REPLY, INCOMPATIBLE, CONSENT_CANCELLED, BRIDGE_UNAVAILABLE and TIMEOUT.

## Registration and dispatch

Use WSS /api/v1/extension/socket. Keep plain text ping and pong for compatibility. All other frames are UTF-8 JSON objects carrying v=1. Reject unknown types, out-of-order registration, nonfinite numbers and oversized payloads. Use strict discriminated schemas from the engine's portable protocol export.

| Direction | Type | Payload and state transition |
| --- | --- | --- |
| Extension → API | hello | Send target once after open. Cloud target has kind=cloud, provider and model from the catalog. CLI target has kind=cli, provider=claude_code or codex and optional model. Omit model for CLI default. |
| API → extension | registered | Issue token only after valid hello. Close unregistered connections after 10 seconds. A change of target requires a new session. |
| API → extension | execute | id, remaining timeoutMs and plan. API generates a fresh ID per invocation. Target is fixed at registration. |
| Extension → API | result | id, content and optional usage, finishReason, generatedMedia. Content may be null for media-only output. |
| Extension → API | error | id and stable code. Never pass provider stderr or credentials through. |
| API → extension | cancel | id. Abort the bridge operation and discard late output. No acknowledgement required. |

No site can invoke execute through external messaging. Send only the configured target and explicit fields from planCall. The portable plan type should use an allowlist. Build the outgoing object field by field because a TypeScript type alone cannot remove extra properties.

```ts
type Plan = Pick<LLMRequest,
  "prompt" | "systemPrompt" | "outputSchema" | "temperature" | "maxTokens" |
  "media" | "expectsMediaOutput" | "webSearch" | "voice" | "lyrics" |
  "extractionModel"
>;
```

Never send extractionApiKey, endpoint credentials, entityId, provider URLs, raw request headers or database rows. Bridge supplies the selected model and its own credentials. Use base64 for generated media to the API. Apply URL storage on the server when the endpoint requests it. The result's usage fields use engine names promptTokens, completionTokens and optional cachedInputTokens. Reject negative or noninteger counters. Wire format validation is separate from deferred validation of the model's answer against the endpoint schema.

## Extension and native host

Publish the native protocol under a browser-safe bridge subpath. Import engine wire types from one portable source. Browser builds must not pull in process, database or provider SDK dependencies. Use a single internal connectNative port. Each request has v, id and type. Replies echo id. Local setup requests use IDs distinct from execution IDs.

| Operation | Request | Successful reply |
| --- | --- | --- |
| health | no arguments | bridgeVersion and supported protocol versions |
| listProviders | no arguments | provider IDs, installation, auth state (including unknown), models and key presence |
| setKey / removeKey | provider and, for setKey only, secret from settings UI | stored boolean, never the secret |
| execute | socket job fields plus selected target | result or error as above |
| cancel | execution id | idempotent, discard late output |

Use Chrome's [native message framing](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Read exactly four length bytes in native byte order then the indicated UTF-8 bytes. Handle split and coalesced reads. Reserve stdout for framed replies. Port loss fails outstanding jobs and triggers subprocess cleanup.

## Bounds and error mapping

Proposed starting limits are four active jobs per socket, no queue, 120 seconds for text, 15 minutes for media. Align browser, application, reverse proxy and server deadlines. The API owns the authoritative deadline. A lost HTTP client cancels its job. Heartbeats never prolong a job.

For the text milestone allow up to 512 KiB per encoded JSON frame. Replace the prototype's 1 KiB WebSocket limit on both send and receive. For larger messages, serialize execute or result once and split the UTF-8 bytes into 256 KiB blocks. Use v1 chunk frames with id, index (zero-based), totalBytes and base64 data. Require contiguous indices and matching final length. Enforce total bounds before allocating, limit aggregate memory across jobs and discard partial transfers on abort. The current implementation uses a 64 MiB serialized job limit and sends contiguous chunks. An acknowledged streaming window remains future work. Check existing HTTP body limits too. Test large video using temporary file spooling or a scoped storage transfer before raising limits. Never return local paths.

| REST status | Suggested code | Example |
| --- | --- | --- |
| 400 | INVALID_SESSION or CONFLICTING_OVERRIDE | Unknown token or provider fields on a token request |
| 413 | TOO_LARGE | Transfer exceeds configured budget |
| 422 | UNSUPPORTED | Selected model lacks the requested capability |
| 429 | BUSY | Socket concurrency exhausted |
| 502 | PROVIDER_FAILED | CLI error, missing output or invalid result envelope |
| 503 | DISCONNECTED | Socket or bridge lost |
| 504 | DEADLINE | Job expired |

Keep project authentication and rate-limit responses unchanged. Use the existing errorResponse helper with a stable error string. Never resubmit to a hosted provider after a supplied token fails.
