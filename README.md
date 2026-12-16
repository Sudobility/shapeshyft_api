# shapeshyft_api

Backend API server for ShapeShyft, an LLM structured output platform.

## Setup

```bash
bun install
cp .env.example .env.local   # Configure DATABASE_URL, Firebase, ENCRYPTION_KEY
bun run db:init              # Create schema, tables, and indexes (idempotent)
bun run dev                  # Start dev server (port 3000)

# db:init is optional -- the same initDatabase() runs on every server boot.
# Run it when you want the schema applied without starting the server, such as
# preparing a fresh database or applying new columns in a release step.
```

## Usage

```bash
# Public: Execute an AI endpoint (project API key auth).
# The path is /ai/<entity-slug>/<project>/<endpoint> -- there is no /invoke suffix.
curl -X POST https://api.shapeshyft.ai/api/v1/ai/my-org/my-project/my-endpoint \
  -H "Authorization: Bearer sk_live_..." -H "Content-Type: application/json" \
  -d '{"text": "Classify this text"}'

# Public: see the prompt that endpoint would send, without calling the LLM
curl -X POST https://api.shapeshyft.ai/api/v1/ai/my-org/my-project/my-endpoint/prompt \
  -H "Authorization: Bearer sk_live_..." -H "Content-Type: application/json" \
  -d '{"text": "Classify this text"}'

# Admin: List projects (Firebase auth)
curl https://api.shapeshyft.ai/api/v1/entities/my-org/projects \
  -H "Authorization: Bearer <firebase-token>"

# Admin: the same call with a personal API key
curl https://api.shapeshyft.ai/api/v1/entities/my-org/projects \
  -H "X-API-Key: shyft_..."

# Admin: the same call as the workspace itself, with an entity API key
curl https://api.shapeshyft.ai/api/v1/entities/my-org/projects \
  -H "X-API-Key: shyftent_..."

# Create a personal API key (Firebase token required)
curl -X POST https://api.shapeshyft.ai/api/v1/users/<uid>/api-keys \
  -H "Authorization: Bearer <firebase-token>" -H "Content-Type: application/json" \
  -d '{"key_name":"CLI"}'
```

## Routes

- **Health** (`/`, `/health`, `/health/ready`) -- unauthenticated; `ready` verifies the database
- **Public** (`/api/v1/ai/*`, `/api/v1/providers/*`) -- AI invocation and provider catalog. The AI routes take a project API key (`sk_live_...`) via `Authorization: Bearer` or `?api_key=`, with an optional per-endpoint IPv4 allowlist.
- **Admin** (`/api/v1/entities/*`, `/api/v1/users/*`, `/api/v1/ratelimits/*`, `/api/v1/invitations/*`) -- Full CRUD for entities, projects, endpoints, keys, analytics, settings. Accepts a Firebase ID token, a personal `shyft_...` key, **or** an entity `shyftent_...` key (the last is limited to `/entities/*` paths and cannot manage API keys).

Use `GET /api/v1/providers/:provider/models` to see the supported models and their input and output capabilities.

| Kind | Input capability | Output capability |
| --- | --- | --- |
| Voice | `voiceInput` for speech recognition or understanding | `voiceOutput` for speech synthesis |
| Audio | `audioInput` for environmental sounds and effects | `audioOutput` for sound-effect generation |
| Music | `musicInput` for understanding music | `musicOutput` for composition |

For a speech input, declare the schema field as `{"type":"string","format":"binary","contentMediaType":"audio/*","x-audio-kind":"voice"}`. Use `"audio"` for effects or `"music"` for a musical recording. A plain audio data URL still works with existing transcription endpoints.

For generated tracks, set `expects_media_output` to `{"voice":true}`, `{"audio":true}`, or `{"music":true}` and select a matching model. Existing TTS endpoints with `{"audio":true}` continue to produce speech. ElevenLabs responses keep the `audio/mpeg` MIME type and identify the track in `generated_media[].audioKind`.

Dedicated audio models expose an `operation` on the provider catalog. For `transcribe`, send one file as an audio data URL and read `data.output.transcription` from the invocation result. For `voice`, `audio`, or `music`, supply `text` or `prompt` in the endpoint input. The model determines the output kind when the endpoint omits it. The fal audio-to-audio models also take one matching effects or music recording.

For `self_hosted_audio`, bind each endpoint to the credential for its model server. Whisper uses an OpenAI-compatible transcription server serving `openai/whisper-large-v3-turbo`. Both Whisper and Kokoro-FastAPI take a base URL ending in `/v1`. ACE-Step takes the native server root and accepts optional `lyrics`. The Stable Audio 3 Small-SFX adapter calls `POST /generate` on the configured server root. The [example worker](examples/self-hosted-audio/stable_audio.py) runs in the upstream stable-audio-3 environment with FastAPI, Uvicorn and SoundFile installed.

> Cohere is reached through its OpenAI-compatible Compatibility API
> (`https://api.cohere.ai/compatibility/v1`), with structured output requested via
> `response_format` because that API has no `tool_choice`.

## Development

```bash
bun run dev          # Dev server with hot reload
bun run test:unit    # Unit tests (Vitest; never plain `bun test`). No `test` script exists.
TEST_DATABASE_URL=postgresql://localhost:5432/shapeshyft_test bun run test:db  # Database tests
bun run typecheck    # TypeScript check
bun run lint         # ESLint
bun run verify       # Typecheck + lint + unit tests
```

## Build & Deploy

```bash
bun run build        # Bundle to dist/ (bun build, target bun) -- production only
bun run start:prod   # Run the built dist/index.js
```

The dev server defaults to port 3000; the Docker image (`Dockerfile`) exposes and
health-checks port 8020, overridable via `PORT`. CI/CD (`.github/workflows`) builds
the Docker image and deploys on pushes to `main`.

## Related Packages

- `@sudobility/shapeshyft_types` -- Shared type definitions
- `shapeshyft_app` -- Frontend web application
- `@sudobility/auth_service`, `@sudobility/entity_service`, `@sudobility/ratelimit_service` -- Backend services

## License

BUSL-1.1
