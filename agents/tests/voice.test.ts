// Slide voiceover: ElevenLabs by default, the free voice (Kokoro) standing in when it can't. No network, no credits:
// the speakers are stand-ins; ffmpeg (the decoder ElevenLabs' MP3s go through) runs for real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ELEVENLABS_VOICES } from "@backend/lib/film/types";
import { decodeSpeech, speakSentences } from "@backend/lib/voice/tts";
import { DEFAULT_VOICE_SETTINGS, ELEVEN_VOICE_IDS, elevenCredits, localVoiceFor, parseVoiceSettings, voiceState } from "@backend/lib/voice/voices";
import { elevenOutage, resetElevenOutage, speakSlide, type Speaker } from "@agents/voiceover";

const speech = (tag: string) => ({ mp3: Buffer.from(tag), duration: 2, captions: [{ text: tag, start: 0, end: 2 }] });

test("new videos use ElevenLabs; videos saved with a free voice keep it", () => {
  assert.deepEqual(parseVoiceSettings({}), DEFAULT_VOICE_SETTINGS);
  assert.equal(DEFAULT_VOICE_SETTINGS.engine, "elevenlabs");
  assert.deepEqual(parseVoiceSettings({ on: true, voice: "bm_george", speed: 1.1, captions: false }), { on: true, engine: "local", voice: "bm_george", speed: 1.1, captions: false });
  // switching the engine keeps a similar voice (same accent and gender)
  assert.equal(parseVoiceSettings({ engine: "elevenlabs", voice: "bm_george" }).voice, "George");
  assert.equal(parseVoiceSettings({ engine: "local", voice: "Daniel" }).voice, "bm_fable");
  assert.equal(parseVoiceSettings({ engine: "elevenlabs", voice: "nobody" }).voice, "Sarah");
  assert.equal(parseVoiceSettings({ engine: "robot", voice: "Liam" }).engine, "elevenlabs");
});

test("slides offer the same ElevenLabs voices as films, each with a free voice to stand in", () => {
  assert.deepEqual([...ELEVEN_VOICE_IDS], [...ELEVENLABS_VOICES]);
  for (const id of ELEVEN_VOICE_IDS) assert.notEqual(localVoiceFor(id), id);
  assert.equal(localVoiceFor("af_bella"), "af_bella");
});

test("ElevenLabs is billed by the character", () => {
  assert.equal(elevenCredits("x".repeat(1000)), 11.2);
  assert.equal(elevenCredits("  Hello   there. "), 0.134);
});

test("a recording by the free voice standing in for ElevenLabs isn't out of date", () => {
  const spec = (voice: object) => ({ narration: "Hello there.", voice: { text: "Hello there.", speed: 1, captions: [{ text: "Hello there." }], ...voice } as never });
  const settings = { voice: "Sarah", speed: 1 };
  assert.equal(voiceState(spec({ voice: "Sarah" }), settings), "ready");
  assert.equal(voiceState(spec({ voice: "af_heart", fallback: { for: "Sarah", reason: "no key" } }), settings), "fallback");
  assert.equal(voiceState(spec({ voice: "af_heart", fallback: { for: "Sarah", reason: "no key" } }), { voice: "Laura", speed: 1 }), "stale");
  assert.equal(voiceState(spec({ voice: "af_heart" }), settings), "stale");
  assert.equal(voiceState(spec({ voice: "Sarah" }), { voice: "Sarah", speed: 1.1 }), "stale");
});

test("ElevenLabs failing: the free voice reads with the closest voice, and keeps reading until Record asks again", async () => {
  resetElevenOutage();
  const calls: string[] = [];
  let down = true;
  const eleven: Speaker = async (_t, voice) => {
    calls.push(`eleven:${voice}`);
    if (down) throw new Error("Kie.ai rejected the API key.");
    return { ...speech("eleven"), credits: 1.2 };
  };
  const local: Speaker = async (_t, voice) => {
    calls.push(`local:${voice}`);
    return speech("local");
  };
  const settings = { engine: "elevenlabs" as const, voice: "George" as const, speed: 1 };
  const told: string[] = [];

  const first = await speakSlide("Hello there.", settings, { eleven, local, onFallback: (r) => told.push(r) });
  assert.deepEqual(calls, ["eleven:George", "local:bm_george"]);
  assert.equal(first.voice, "bm_george");
  assert.deepEqual(first.fallback, { for: "George", reason: "Kie.ai rejected the API key." });
  assert.equal(first.outageStarted, true);
  assert.equal(first.credits, 0);
  assert.deepEqual(told, ["Kie.ai rejected the API key."]);
  assert.ok(elevenOutage());

  // the next slide doesn't wait for ElevenLabs to fail again
  calls.length = 0;
  const second = await speakSlide("Next.", settings, { eleven, local });
  assert.deepEqual(calls, ["local:bm_george"]);
  assert.equal(second.outageStarted, false);
  assert.equal(second.fallback?.for, "George");

  // Record pressed on a slide: ElevenLabs is asked again, and working again ends the wait
  down = false;
  calls.length = 0;
  const again = await speakSlide("Next.", settings, { eleven, local, retry: true });
  assert.deepEqual(calls, ["eleven:George"]);
  assert.equal(again.voice, "George");
  assert.equal(again.credits, 1.2);
  assert.equal(again.fallback, undefined);
  assert.equal(elevenOutage(), null);
});

test("the free voice chosen: ElevenLabs is never asked", async () => {
  resetElevenOutage();
  const eleven: Speaker = async () => assert.fail("ElevenLabs was called");
  const got = await speakSlide("Hi.", { engine: "local", voice: "af_bella", speed: 1 }, { eleven, local: async () => speech("local") });
  assert.equal(got.voice, "af_bella");
  assert.equal(got.fallback, undefined);
});

test("ElevenLabs' MP3: silence trimmed at both ends, read at the chosen speed, 24 kHz mono", async () => {
  // 0.5 s of silence, a 1 s tone, 0.5 s of silence, as ElevenLabs sends it (MP3, 44.1 kHz)
  const mp3 = execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100", "-af", "adelay=500:all=1,apad=pad_dur=0.5", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "pipe:1"],
    { maxBuffer: 10e6 },
  );
  const normal = await decodeSpeech(mp3);
  assert.ok(Math.abs(normal.length / 24000 - 1) < 0.08, `trimmed to the tone: ${normal.length / 24000}s`);
  const faster = await decodeSpeech(mp3, 1.2);
  assert.ok(Math.abs(faster.length / 24000 - 1 / 1.2) < 0.08, `1.2× faster: ${faster.length / 24000}s`);
  await assert.rejects(decodeSpeech(Buffer.from("not audio")), /couldn't be read/);
});

test("sentences recorded at once are joined in order, each caption timed to its sentence", async () => {
  const seconds: Record<string, number> = { "First one.": 1, "Second, longer one.": 2, "Third.": 0.5 };
  // the sentences finish out of order
  const got = await speakSentences(
    "First one. Second, longer one. Third.",
    async (s) => {
      await new Promise((r) => setTimeout(r, s === "First one." ? 30 : 0));
      return new Float32Array(Math.round(seconds[s] * 24000));
    },
    3,
  );
  assert.deepEqual(got.captions, [
    { text: "First one.", start: 0, end: 1 },
    { text: "Second, longer one.", start: 1.28, end: 3.28 },
    { text: "Third.", start: 3.56, end: 4.06 },
  ]);
  assert.equal(got.duration, 4.06);
  assert.ok(got.mp3.length > 1000);
});
