import { afterEach, expect, it, vi } from "vitest";
import {
  getAudioOperation,
  getModelCapabilities,
} from "@sudobility/shapeshyft_engine";
import { createImageProvider } from "./image-provider";

const request = {
  prompt: "Sing these words",
  systemPrompt: "Private endpoint instructions",
  outputSchema: {},
};
const recording = {
  type: "audio",
  format: "base64",
  mimeType: "audio/wav",
  audioKind: "voice",
  data: "UklGRg==",
} as const;
const config = { apiKey: "test", endpointUrl: "http://localhost:5555/v1" };
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["openai", "gpt-transcribe", "model"],
  ["self_hosted_audio", "openai/whisper-large-v3-turbo", "model"],
  ["mistral", "voxtral-mini-transcribe-3-0", "model"],
  ["elevenlabs", "scribe_v2", "model_id"],
] as const)(
  "uploads the recording to %s transcription",
  async (provider, model, field) => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toMatch(/speech-to-text$|audio\/transcriptions$/);
      const form = init.body as FormData;
      expect(form.get(field)).toBe(model);
      expect(await (form.get("file") as File).text()).toBe("RIFF");
      return Response.json({ text: "Hello there", duration: 2 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await createImageProvider(provider, config).generate({
      ...request,
      model,
      media: [recording],
    });
    expect(res.content).toEqual({ transcription: "Hello there" });
    expect(res.transcription?.billedSeconds).toBe(2);
  }
);

it("uses Deepgram's recording body, token header and nested transcript", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toMatch(/listen\?model=nova-3$/);
      expect(new Headers(init.headers).get("Authorization")).toBe("Token test");
      expect(await (init.body as File).text()).toBe("RIFF");
      return Response.json({
        metadata: { duration: 4 },
        results: { channels: [{ alternatives: [{ transcript: "Hi" }] }] },
      });
    })
  );
  const res = await createImageProvider("deepgram", config).generate({
    ...request,
    media: [recording],
  });
  expect(res.content).toEqual({ transcription: "Hi" });
});

it.each([
  ["mistral", "voxtral-mini-tts-3-0", "input", "voice"],
  ["openai", "tts-1", "input", "voice"],
  ["self_hosted_audio", "hexgrad/Kokoro-82M", "input", "voice"],
  ["deepgram", "aura-2-thalia-en", "text", "voice"],
  ["gemini", "gemini-3.8-flash-tts", "input", "voice"],
  ["gemini", "lyria-3.5", "input", "music"],
  [
    "self_hosted_audio",
    "stabilityai/stable-audio-3-small-sfx",
    "prompt",
    "audio",
  ],
] as const)(
  "sends literal text and identifies output for %s %s",
  async (provider, model, field, kind) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        expect(body[field]).toBe(request.prompt);
        if (provider === "gemini")
          return Response.json({
            steps: [
              {
                type: "model_output",
                content: [
                  { type: "audio", data: "UklGRg==", mime_type: "audio/wav" },
                ],
              },
            ],
          });
        if (provider === "mistral")
          return Response.json({ audio_data: "UklGRg==" });
        return new Response("RIFF", {
          headers: { "Content-Type": "audio/wav" },
        });
      })
    );
    const res = await createImageProvider(provider, config).generate({
      ...request,
      model,
    });
    expect(res.generatedMedia?.[0]).toMatchObject({
      audioKind: kind,
      data: "UklGRg==",
    });
  }
);

it.each(["sfx", "music"])("edits a %s reference with fal", async variant => {
  const kind = variant === "sfx" ? "audio" : "music";
  const model = `fal-ai/stable-audio-3/small/${variant}/audio-to-audio`;
  expect(getModelCapabilities(model)[`${kind}Input`]).toBe(true);
  const fetchMock = vi
    .fn()
    .mockImplementationOnce(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://fal.run/" + model);
      expect(JSON.parse(String(init.body)).audio_url).toBe(
        "data:audio/wav;base64,UklGRg=="
      );
      return Response.json({
        audio: { url: "https://media.fal.ai/result.mp3" },
      });
    })
    .mockResolvedValueOnce(
      new Response("RIFF", { headers: { "Content-Type": "audio/mpeg" } })
    );
  vi.stubGlobal("fetch", fetchMock);
  const res = await createImageProvider("fal", config).generate({
    ...request,
    model,
    media: [{ ...recording, audioKind: kind }],
  });
  expect(res.generatedMedia?.[0]?.audioKind).toBe(kind);
  expect(fetchMock.mock.calls[1]?.[1].headers).toBeUndefined();
});

it("finishes an ACE-Step task on the configured host", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { task_id: "job" } }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            status: 1,
            result: JSON.stringify([{ file: "/v1/audio?path=test" }]),
          },
        ],
      })
    )
    .mockResolvedValueOnce(
      new Response("audio", { headers: { "Content-Type": "audio/mpeg" } })
    );
  vi.stubGlobal("fetch", fetchMock);
  const res = await createImageProvider("self_hosted_audio", {
    endpointUrl: "http://localhost:5555",
  }).generate({ ...request, model: "acestep-v15-turbo", lyrics: "Verse one" });
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
    "http://localhost:5555/release_task",
    "http://localhost:5555/query_result",
    "http://localhost:5555/v1/audio?path=test",
  ]);
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body).lyrics).toBe("Verse one");
  expect(res.generatedMedia?.[0]?.audioKind).toBe("music");
});

it("rejects an incompatible operation before calling the provider", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  expect(getAudioOperation("fal", "tts-1")).toBeUndefined();
  await expect(
    createImageProvider("openai", config).generate({
      ...request,
      model: "tts-1",
      expectsMediaOutput: { music: true },
    })
  ).rejects.toThrow("Incompatible");
  expect(fetchMock).not.toHaveBeenCalled();
});
