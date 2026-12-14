import { describe, expect, it } from "vitest";
import {
  extractMediaFromInput,
  getModelCapabilities,
  validateMediaCapabilities,
} from "@sudobility/shapeshyft_engine";
import { detectRequiredCapabilities } from "@sudobility/shapeshyft_engine/types";

describe("audio capabilities", () => {
  it("distinguishes synthesis, recognition, sound effects, and music", () => {
    expect(getModelCapabilities("eleven_multilingual_v2")).toMatchObject({
      voiceOutput: true,
      audioOutput: false,
    });
    expect(getModelCapabilities("whisper-large-v3")).toMatchObject({
      voiceInput: true,
      audioInput: false,
      musicInput: false,
    });
    expect(getModelCapabilities("eleven_text_to_sound_v3").audioOutput).toBe(
      true
    );
    expect(getModelCapabilities("music_v2_5").musicOutput).toBe(true);
  });

  it.each(["voice", "music", "audio", undefined] as const)(
    "uses the declared kind %s when validating a recording for Whisper",
    kind => {
      const item = {
        type: "string",
        contentMediaType: "audio/wav",
        "x-audio-kind": kind,
      };
      const schema = {
        type: "object",
        properties: { clips: { type: "array", items: item } },
      };
      const extraction = extractMediaFromInput(
        { clips: ["data:audio/wav;base64,YQ=="] },
        schema
      );
      const media = extraction.result!.media;
      expect(media[0]?.audioKind).toBe(kind);
      expect(
        validateMediaCapabilities({
          provider: "groq",
          model: "whisper-large-v3",
          inputMedia: media,
          expectsOutput: {},
        }).valid
      ).toBe(kind === "voice" || kind === undefined);
      expect(detectRequiredCapabilities(null, schema, false)).toEqual(
        kind ? { [`${kind}Output`]: true } : {}
      );
    }
  );
});
