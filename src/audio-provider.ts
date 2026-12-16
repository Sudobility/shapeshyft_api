import {
  defaultModelFor,
  getAudioOperation,
  getModelPricing,
  type AudioOperation,
  type createLLMProvider,
} from "@sudobility/shapeshyft_engine";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";

type Factory = typeof createLLMProvider;
type Provider = Parameters<Factory>[0];
type Config = Parameters<Factory>[1];
type Request = Parameters<ReturnType<Factory>["generate"]>[0];
type Result = Awaited<ReturnType<ReturnType<Factory>["generate"]>>;

async function checked(url: string, init: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error(`Audio provider returned HTTP ${response.status}`);
  return response;
}

function postJson(
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal
): RequestInit {
  return {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  };
}

function recording(request: Request) {
  const [file] = request.media ?? [];
  if (
    request.media?.length !== 1 ||
    file?.type !== "audio" ||
    file.format !== "base64" ||
    (file.audioKind && file.audioKind !== "voice")
  )
    throw new Error("Transcription requires one base64 voice recording");
  const bytes = Uint8Array.from(Buffer.from(file.data, "base64"));
  if (!bytes.length) throw new Error("Empty recording");
  return new File(
    [bytes],
    "recording." +
      (file.mimeType === "audio/mpeg" ? "mp3" : file.mimeType.split("/")[1]),
    { type: file.mimeType }
  );
}

async function transcribe(
  provider: Provider,
  model: string,
  request: Request,
  base: string,
  headers: Record<string, string>,
  signal: AbortSignal
) {
  const file = recording(request);
  if (provider === "deepgram") {
    const res = await checked(
      base + "/listen?model=" + encodeURIComponent(model),
      {
        method: "POST",
        headers: { ...headers, "Content-Type": file.type },
        body: file,
        signal,
      }
    );
    const json = z
      .object({
        results: z.object({
          channels: z.array(
            z.object({
              alternatives: z.array(z.object({ transcript: z.string() })),
            })
          ),
        }),
        metadata: z.object({ duration: z.number() }).optional(),
      })
      .parse(await res.json());
    return {
      text: json.results?.channels?.[0]?.alternatives?.[0]?.transcript,
      seconds: json.metadata?.duration,
      tokens: undefined,
    };
  }
  const form = new FormData();
  form.append("file", file);
  const scribe = provider === "elevenlabs";
  form.append(scribe ? "model_id" : "model", model);
  if (model === "whisper-1") form.append("response_format", "verbose_json");
  const res = await checked(
    base + (scribe ? "/speech-to-text" : "/audio/transcriptions"),
    { method: "POST", headers, body: form, signal }
  );
  const json = z
    .object({
      text: z.string(),
      duration: z.number().optional(),
      usage: z
        .object({
          input_tokens: z.number().optional(),
          output_tokens: z.number().optional(),
          input_token_details: z
            .object({ audio_tokens: z.number().optional() })
            .optional(),
          seconds: z.number().optional(),
          prompt_audio_seconds: z.number().optional(),
        })
        .optional(),
      words: z.array(z.object({ end: z.number().nullish() })).optional(),
    })
    .parse(await res.json());
  return {
    text: json.text,
    tokens:
      json.usage?.input_tokens !== undefined &&
      json.usage.output_tokens !== undefined
        ? {
            promptTokens: json.usage.input_tokens,
            completionTokens: json.usage.output_tokens,
            totalTokens: json.usage.input_tokens + json.usage.output_tokens,
            audioInputTokens: json.usage.input_token_details?.audio_tokens,
          }
        : undefined,
    seconds:
      json.duration ??
      json.usage?.seconds ??
      json.usage?.prompt_audio_seconds ??
      json.words?.at(-1)?.end,
  };
}

async function audioBytes(response: Response, fallback: string) {
  const data = Buffer.from(await response.arrayBuffer()).toString("base64");
  const type = response.headers.get("content-type")?.split(";")[0];
  if (type && !type.startsWith("audio/") && type !== "application/octet-stream")
    throw new Error("Expected audio bytes from provider");
  return { data, mimeType: type?.startsWith("audio/") ? type : fallback };
}

async function aceMusic(
  base: string,
  model: string,
  request: Request,
  headers: Record<string, string>,
  signal: AbortSignal
) {
  const submit = await checked(
    base + "/release_task",
    postJson(
      {
        model,
        prompt: request.prompt,
        lyrics: request.lyrics,
        batch_size: 1,
        audio_format: "mp3",
      },
      headers,
      signal
    )
  );
  const id = z
    .object({ data: z.object({ task_id: z.string() }) })
    .parse(await submit.json()).data.task_id;
  if (!id) throw new Error("ACE-Step returned no task ID");
  for (;;) {
    const res = await checked(
      base + "/query_result",
      postJson({ task_id_list: [id] }, headers, signal)
    );
    const item = z
      .object({
        data: z.array(
          z.object({ status: z.number(), result: z.unknown().optional() })
        ),
      })
      .parse(await res.json()).data[0];
    if (!item || item.status === 2)
      throw new Error("ACE-Step generation failed");
    if (item.status === 1) {
      const files = z
        .array(z.object({ file: z.string() }))
        .parse(
          typeof item.result === "string"
            ? JSON.parse(item.result)
            : item.result
        );
      if (!files?.[0]?.file) throw new Error("ACE-Step returned no audio file");
      const url = new URL(files[0].file, base + "/");
      if (url.origin !== new URL(base).origin)
        throw new Error("Unexpected ACE-Step file origin");
      return audioBytes(
        await checked(url.href, { headers, signal, redirect: "error" }),
        "audio/mpeg"
      );
    }
    await delay(1000, undefined, { signal });
  }
}

async function synthesize(
  usage: Result["usage"],
  provider: Provider,
  model: string,
  kind: Exclude<AudioOperation, "transcribe">,
  request: Request,
  base: string,
  headers: Record<string, string>,
  signal: AbortSignal
) {
  const text = request.prompt;
  if (!text.trim()) throw new Error("Expected a text prompt");
  const edit = provider === "fal" && model.endsWith("/audio-to-audio");
  const ref = request.media?.[0];
  if (
    edit &&
    (request.media?.length !== 1 ||
      ref?.type !== "audio" ||
      ref.format !== "base64" ||
      (ref.audioKind && ref.audioKind !== kind))
  )
    throw new Error("Expected one matching audio reference");
  if (!edit && request.media?.length)
    throw new Error("This model accepts text only");
  if (provider === "fal") {
    const res = await checked(
      base + "/" + model,
      postJson(
        {
          prompt: text,
          audio_url:
            edit && ref ? `data:${ref.mimeType};base64,${ref.data}` : undefined,
          output_format: "mp3",
          sync_mode: true,
        },
        headers,
        signal
      )
    );
    const url = z
      .object({ audio: z.object({ url: z.string() }) })
      .parse(await res.json()).audio.url;
    if (typeof url !== "string") throw new Error("fal returned no audio URL");
    if (
      !/^data:(audio\/[\w.+-]+|application\/octet-stream);base64,/.test(url) &&
      new URL(url).protocol !== "https:"
    )
      throw new Error("Invalid fal media URL");
    return audioBytes(await checked(url, { signal }), "audio/mpeg");
  }
  if (provider === "gemini") {
    const response = await checked(
      base + "/interactions",
      postJson(
        {
          model,
          input:
            kind === "voice" && request.voice
              ? [
                  {
                    type: "user_input",
                    content: [
                      {
                        type: "text",
                        text,
                        annotations: [
                          { type: "speech_metadata", speaker: "Narrator" },
                        ],
                      },
                    ],
                  },
                ]
              : text,
          generation_config:
            kind === "voice" && request.voice
              ? {
                  speech_config: {
                    speakers: [{ speaker: "Narrator", voice: request.voice }],
                  },
                }
              : undefined,
          store: false,
          response_format: { type: "audio" },
        },
        headers,
        signal
      )
    );
    const block = z.object({
      type: z.string(),
      mime_type: z.string().optional(),
      data: z.string().optional(),
    });
    const json = z
      .object({
        usage: z
          .object({
            total_input_tokens: z.number().optional(),
            total_output_tokens: z.number().optional(),
          })
          .optional(),
        steps: z
          .array(
            z.object({ type: z.string(), content: z.array(block).optional() })
          )
          .optional(),
        outputs: z.array(block).optional(),
      })
      .parse(await response.json());
    usage.promptTokens = json.usage?.total_input_tokens ?? 0;
    usage.completionTokens = json.usage?.total_output_tokens ?? 0;
    usage.totalTokens = usage.promptTokens + usage.completionTokens;
    const blocks = (json.steps ?? [])
      .filter(s => s.type === "model_output")
      .flatMap(s => s.content ?? []);
    const audio = [...blocks, ...(json.outputs ?? [])].find(
      b => b?.type === "audio" && b.data
    );
    if (!audio?.mime_type?.startsWith("audio/"))
      throw new Error("Google returned no audio");
    return { data: audio.data as string, mimeType: audio.mime_type as string };
  }
  if (provider === "self_hosted_audio" && kind === "music")
    return aceMusic(base, model, request, headers, signal);
  if (provider === "self_hosted_audio" && kind === "audio")
    return audioBytes(
      await checked(
        base + "/generate",
        postJson({ prompt: text }, headers, signal)
      ),
      "audio/wav"
    );
  if (provider === "deepgram")
    return audioBytes(
      await checked(
        base + "/speak?model=" + encodeURIComponent(model) + "&encoding=mp3",
        postJson({ text }, headers, signal)
      ),
      "audio/mpeg"
    );
  if (provider === "mistral") {
    const res = await checked(
      base + "/audio/speech",
      postJson(
        {
          model,
          input: text,
          voice_id: request.voice ?? "gb_jane_neutral",
          response_format: "mp3",
        },
        headers,
        signal
      )
    );
    return {
      data: z.object({ audio_data: z.string() }).parse(await res.json())
        .audio_data,
      mimeType: "audio/mpeg",
    };
  }
  const pcm = model === "gpt-4o-mini-tts";
  const kokoro = provider === "self_hosted_audio";
  return audioBytes(
    await checked(
      base + "/audio/speech",
      postJson(
        {
          model: kokoro ? "kokoro" : model,
          input: text,
          voice: request.voice ?? (kokoro ? "af_heart" : "alloy"),
          response_format: pcm ? "wav" : "mp3",
        },
        headers,
        signal
      )
    ),
    pcm ? "audio/wav" : "audio/mpeg"
  );
}

function wavDuration(data: string): number | undefined {
  const bytes = Buffer.from(data, "base64");
  if (
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE"
  )
    return;
  let byteRate = 0;
  for (let i = 12; i + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(i + 4);
    const id = bytes.toString("ascii", i, i + 4);
    if (id === "fmt " && length >= 16 && i + 24 <= bytes.length)
      byteRate = bytes.readUInt32LE(i + 16);
    if (id === "data" && byteRate)
      return Math.min(length, bytes.length - i - 8) / byteRate;
    i += 8 + length + (length % 2);
  }
}

const bases: Partial<Record<Provider, string>> = {
  openai: "https://api.openai.com/v1",
  mistral: "https://api.mistral.ai/v1",
  elevenlabs: "https://api.elevenlabs.io/v1",
  deepgram: "https://api.deepgram.com/v1",
  fal: "https://fal.run",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

async function generate(
  provider: Provider,
  model: string,
  operation: AudioOperation,
  request: Request,
  config: Config
): Promise<Result> {
  const started = Date.now();
  const base =
    provider === "self_hosted_audio"
      ? config.endpointUrl?.replace(/\/+$/, "")
      : bases[provider];
  if (!base) throw new Error("A model server endpoint URL is required");
  if (provider !== "self_hosted_audio" && !config.apiKey)
    throw new Error(`${provider} API key is required`);
  if (
    Object.entries(request.expectsMediaOutput ?? {}).some(
      ([kind, on]) => on && kind !== operation
    )
  )
    throw new Error("Incompatible audio model output");
  const headers: Record<string, string> = {};
  if (config.apiKey) {
    if (provider === "elevenlabs") headers["xi-api-key"] = config.apiKey;
    else if (provider === "gemini") {
      headers["x-goog-api-key"] = config.apiKey;
      headers["Api-Revision"] = "2026-05-20";
    } else
      headers.Authorization =
        (provider === "deepgram"
          ? "Token "
          : provider === "fal"
            ? "Key "
            : "Bearer ") + config.apiKey;
  }
  const signal = AbortSignal.timeout(config.timeoutMs ?? 600000);
  const usage: Result["usage"] = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };
  if (operation === "transcribe") {
    const { text, seconds, tokens } = await transcribe(
      provider,
      model,
      request,
      base,
      headers,
      signal
    );
    if (typeof text !== "string")
      throw new Error("Provider returned no transcription");
    return {
      provider,
      model,
      usage: tokens ?? usage,
      latencyMs: Date.now() - started,
      rawResponse: text,
      content: { transcription: text },
      transcription:
        !tokens &&
        typeof seconds === "number" &&
        Number.isFinite(seconds) &&
        seconds >= 0
          ? { model, billedSeconds: seconds }
          : undefined,
    };
  }
  const audio = await synthesize(
    usage,
    provider,
    model,
    operation,
    request,
    base,
    headers,
    signal
  );
  if (!audio.data) throw new Error("Provider returned empty audio");
  if (model === "gpt-4o-mini-tts") {
    const seconds = wavDuration(audio.data);
    if (seconds !== undefined)
      usage.billedCostCents =
        (seconds / 60) *
        (getModelPricing(model, { provider }).audioOutput ?? 0);
  }
  const rate = getModelPricing(model, { provider }).characterInputPerThousand;
  if (rate !== undefined)
    usage.billedCostCents = ([...request.prompt].length / 1000) * rate;
  return {
    provider,
    model,
    usage,
    latencyMs: Date.now() - started,
    rawResponse: "[generated audio]",
    content: { mediaGenerated: true },
    generatedMedia: [{ type: "audio", audioKind: operation, ...audio }],
  };
}

export function withAudioModels(
  base: ReturnType<Factory>,
  provider: Provider,
  config: Config
): ReturnType<Factory> {
  return new Proxy(base, {
    get(target, property) {
      if (property === "generate")
        return (request: Request) => {
          const model =
            request.model ?? config.model ?? defaultModelFor(provider);
          const op = getAudioOperation(provider, model);
          return model && op
            ? generate(provider, model, op, request, config)
            : target.generate(request);
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
