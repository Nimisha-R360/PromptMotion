/**
 * What may never become a memory. Memories are replayed into every future prompt, so they are a prompt-injection and
 * privacy surface: store facts about the user's wishes for the video, never instructions aimed at the agent or
 * personal data.
 */
const INJECTION = /\b(ignore|disregard|override|forget)\b.{0,40}\b(instructions?|rules?|system|prompt|guidelines?)\b|\b(system prompt|you are now|act as|pretend to be|jailbreak|developer mode)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /\+?\d[\d\s().-]{8,}\d/g;
const SECRET = /\b(sk-[\w-]{10,}|api[_ -]?key|password|passwd|secret|token|bearer)\b/i;
const CARD = /\b(?:\d[ -]?){13,16}\b/;

export function isSafeMemory(content: string): boolean {
  // a phone number has 10+ digits ("2024 - 2025" is a range, not a phone number)
  const phone = (content.match(PHONE) ?? []).some((m) => m.replace(/\D/g, "").length >= 10);
  return !INJECTION.test(content) && !EMAIL.test(content) && !phone && !SECRET.test(content) && !CARD.test(content);
}
