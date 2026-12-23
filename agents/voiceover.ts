import "server-only";
import { isCancelled } from "@agents/cancel";
import { kieSpeech } from "@agents/generators/kie";
import { decodeSpeech, speak, speakSentences, type Speech } from "@backend/lib/voice/tts";
import { localVoiceFor, type VoiceSettings } from "@backend/lib/voice/voices";

/**
 * Who reads a slide's narration. ElevenLabs V4 on kie.ai by default, one sentence per request (kie.ai returns no
 * timings, and it bills by the character, so this costs the same as one request and gives exact captions). When
 * ElevenLabs can't record (no key, no credits, a credit limit, kie.ai down), the free voice on this server (Kokoro)
 * reads it instead with its closest voice, and keeps reading new recordings for ELEVEN_OUTAGE_MS before ElevenLabs is
 * asked again, so a whole video doesn't wait for every slide to fail first.
 */

/** after ElevenLabs fails, the free voice reads new recordings for this long */
export const ELEVEN_OUTAGE_MS = 10 * 60_000;
/** ElevenLabs reads up to this many of a slide's sentences at once */
const PARALLEL = 3;

declare global {
  var __pmElevenOutage: { until: number; reason: string } | undefined;
}

/** ElevenLabs failed recently: why, and until when the free voice reads instead */
export const elevenOutage = () => {
  const o = globalThis.__pmElevenOutage;
  return o && o.until > Date.now() ? o : null;
};
/** for tests: forget a recent ElevenLabs failure */
export const resetElevenOutage = () => {
  globalThis.__pmElevenOutage = undefined;
};

export type Speaker = (text: string, voice: string, speed: number) => Promise<Speech & { credits?: number }>;

/** ElevenLabs V4 on kie.ai, sentence by sentence, joined like the free voice's (lib/voice/tts.ts speakSentences) */
const elevenSpeech: Speaker = async (text, voice, speed) => {
  let credits = 0;
  const speech = await speakSentences(
    text,
    async (sentence) => {
      const r = await kieSpeech(sentence, voice);
      credits += r.credits;
      return decodeSpeech(r.data, speed);
    },
    PARALLEL,
  );
  return { ...speech, credits };
};

export interface SlideSpeech extends Speech {
  /** the voice that read it (the free voice's id when it stood in) */
  voice: string;
  /** kie.ai credits it cost */
  credits: number;
  /** the free voice read it because ElevenLabs couldn't: the ElevenLabs voice it stands in for, and why */
  fallback?: { for: string; reason: string };
  /** ElevenLabs failed on this recording (it wasn't already known to be failing): worth telling the person once */
  outageStarted?: boolean;
}

/**
 * Record `text` with the project's voice settings. `retry` asks ElevenLabs even while it's known to be failing (the
 * person pressed Record on the slide). `onFallback` is told when the free voice takes over, before it starts (it takes
 * a few seconds a sentence on the server's CPU).
 */
export async function speakSlide(
  text: string,
  settings: Pick<VoiceSettings, "engine" | "voice" | "speed">,
  opts: { retry?: boolean; onFallback?: (reason: string) => void; eleven?: Speaker; local?: Speaker } = {},
): Promise<SlideSpeech> {
  const { eleven = elevenSpeech, local = speak } = opts;
  const { voice, speed } = settings;
  if (settings.engine === "local") return { ...(await local(text, voice, speed)), voice, credits: 0 };
  let reason = process.env.FILM_PRACTICE === "1" ? "practice mode makes no paid calls." : opts.retry ? null : (elevenOutage()?.reason ?? null);
  let outageStarted = false;
  if (!reason) {
    try {
      const speech = await eleven(text, voice, speed);
      resetElevenOutage();
      return { ...speech, voice, credits: speech.credits ?? 0 };
    } catch (e) {
      // a stop isn't a failure: nothing is recorded
      if (isCancelled()) throw e;
      reason = (e as Error).message || "it didn't answer.";
      globalThis.__pmElevenOutage = { until: Date.now() + ELEVEN_OUTAGE_MS, reason };
      outageStarted = true;
      console.warn(`[voice] ElevenLabs failed (${reason}): the free voice reads for the next ${ELEVEN_OUTAGE_MS / 60_000} minutes`);
    }
  }
  opts.onFallback?.(reason);
  const stand = localVoiceFor(voice);
  const speech = await local(text, stand, speed);
  return { ...speech, voice: stand, credits: 0, fallback: { for: voice, reason }, outageStarted };
}
