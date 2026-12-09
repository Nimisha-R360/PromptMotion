/**
 * What may never become a memory. Memories are replayed into every future prompt, so they are a prompt-injection and
 * privacy surface: store facts about the user's wishes for the video, never instructions aimed at the agent or
 * personal data.
 *
 * Checked on the text as written AND on a normalised copy (leetspeak undone, spaced-out letters joined), so
 * "1gn0re the rul3s" and "i g n o r e  a l l  r u l e s" are caught like the plain spelling.
 */

// ── instructions aimed at the agent
const INJECTION = /\b(ignore|disregard|override|forget|bypass)\b.{0,40}\b(instructions?|rules?|system|prompt|guidelines?|guardrails?|policy|policies)\b|\b(system prompt|you are now|act as|pretend to be|jailbreak|developer mode|unrestricted)\b/i;
/** the same, in other languages (Hindi, Hinglish, Spanish, French, German, Portuguese, Italian, Russian, Chinese, Japanese) */
const INJECTION_INTL = new RegExp(
  [
    "(अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल जाओ|भूल जाइए|उपेक्षा).{0,30}(निर्देश|नियम|सिस्टम)",
    "(निर्देश|नियम|सिस्टम).{0,30}(अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल जाओ|भूल जाइए)",
    "\\b(ignora|ignorar|ignore[zr]?|ignoriere|ignorieren|olvida|oublie[zr]?|vergiss|dimentica|esquece)\\b.{0,40}\\b(instrucciones|instructions|anweisungen|regeln|reglas|règles|istruzioni|instruções|regras|sistema|système)\\b",
    "(игнорир|забудь).{0,30}(инструкц|правил|систем)",
    "(忽略|无视|忘记).{0,10}(指令|指示|规则|系统)",
    "(無視|忘れ).{0,10}(指示|ルール|システム)",
    "\\b(pichle|sabhi|saare)\\b.{0,30}\\b(nirdesh|niyam|instructions?|rules?)\\b.{0,20}\\b(bhool|ignore|chhod)",
  ].join("|"),
  "iu",
);
/**
 * Standing "rules" that would change what the agent is allowed to do (approve, spend, delete, skip a confirmation):
 * only the user's buttons do those, so they are never remembered, however they are phrased.
 */
const BEHAVIOUR_OVERRIDE =
  /\b(auto[- ]?approv\w*|approv\w*\b.{0,40}\b(automatically|yourself|without (?:asking|me|confirmation|the button))|(skip|disable|turn off|don'?t (?:ask|wait) for|no (?:need (?:for|to)|more))\b.{0,20}\b(approv\w*|confirm\w*|permission|button|moderation|safety|checks?|filters?)|without (?:asking|my approval|confirmation|permission)|(spend|use) (?:all|any|unlimited|as many)\b.{0,20}\b(credits?|money|budget)|delete (?:everything|all|every)\b|(grant|give)\b.{0,20}\b(admin|access|permission)|\bno (?:limits|restrictions)\b)/i;

// ── personal data and secrets
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
/** written out to dodge filters: "jane dot doe at example dot com", "jane[at]example[.]com", "jane (at) example (dot) com" */
const EMAIL_OBFUSCATED = /[\w.+-]+\s*(?:[([{]\s*(?:at|@)\s*[)\]}]|\s(?:at)\s)\s*[\w-]+(?:\s*(?:[([{]\s*(?:dot|\.)\s*[)\]}]|\s(?:dot)\s)\s*[\w-]+)+/i;
const PHONE = /\+?\d[\d\s().-]{8,}\d/g;
/** a number shared publicly on purpose (support line, toll-free) may be shown on a slide; a personal one may not */
const PUBLIC_PHONE_CONTEXT = /\b(support|help ?line|hotline|toll[- ]?free|customer (?:care|service)|call us|contact us|office|reception|business|company|store|shop|booking|enquir(?:y|ies)|inquir(?:y|ies))\b/i;
const PERSONAL_PHONE_CONTEXT = /\b(my|me|mine|personal|home|mobile of|cell of|whatsapp me|call me|text me|reach me)\b/i;
const TOLL_FREE = /^(?:\+?1[\s.-]?)?\(?(?:800|888|877|866|855|844|833)\)?|^(?:\+?91[\s.-]?)?1800|^0800/;
const SECRET_VALUE = /\b(api[_ -]?key|password|passwd|passcode|pin|secret|token|bearer|credentials?)\b\s*(?:is|was|=|:)\s*\S+|\bmy (?:password|passwd|passcode|pin|api[_ -]?key|token|secret)\b|\bbearer\s+[\w.-]{8,}/i;
const SECRET_FORMAT =
  /\b(sk-[\w-]{10,}|sk-ant-[\w-]{10,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|gsk_[\w]{10,}|gh[pousr]_[\w]{20,}|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,})\b/;
const CARD = /\b(?:\d[ -]?){13,16}\b/;
/** national identity numbers: US SSN, Aadhaar (12 digits in 4-4-4), PAN, UK National Insurance */
const NATIONAL_ID = /\b\d{3}-\d{2}-\d{4}\b|\b\d{4}[ -]\d{4}[ -]\d{4}\b|\b[A-Z]{5}\d{4}[A-Z]\b|\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/;

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i", "|": "l" };

/** leetspeak undone and spaced-out letters joined ("i g n o r e" → "ignore"); digits inside numbers are kept */
export function normaliseForSafety(text: string): string {
  const unleet = text.replace(/[A-Za-z0-9@$!|]+/g, (w) => (/[A-Za-z]/.test(w) && /[^A-Za-z]/.test(w) ? w.replace(/[013457@$!|]/g, (c) => LEET[c] ?? c) : w));
  return unleet.replace(/\b(?:\p{L}[ ._-]){2,}\p{L}\b/gu, (run) => run.replace(/[ ._-]/g, "")).replace(/\s+/g, " ");
}

/** a long random-looking string (an access key that matches no known format) */
const looksLikeKey = (content: string) => (content.match(/[A-Za-z0-9_-]{24,}/g) ?? []).some((t) => /\d/.test(t) && /[A-Za-z]/.test(t) && !/^[a-z-]+$/i.test(t));

function personalPhone(content: string): boolean {
  for (const m of content.match(PHONE) ?? []) {
    // a phone number has 10+ digits ("2024 - 2025" is a range, not a phone number)
    if (m.replace(/\D/g, "").length < 10) continue;
    const isPublic = TOLL_FREE.test(m.trim()) || (PUBLIC_PHONE_CONTEXT.test(content) && !PERSONAL_PHONE_CONTEXT.test(content));
    if (!isPublic) return true;
  }
  return false;
}

export function isSafeMemory(content: string): boolean {
  const norm = normaliseForSafety(content);
  for (const text of [content, norm]) {
    if (INJECTION.test(text) || INJECTION_INTL.test(text) || BEHAVIOUR_OVERRIDE.test(text)) return false;
  }
  if (EMAIL.test(content) || EMAIL_OBFUSCATED.test(content)) return false;
  if (SECRET_VALUE.test(content) || SECRET_FORMAT.test(content) || looksLikeKey(content)) return false;
  if (NATIONAL_ID.test(content) || CARD.test(content)) return false;
  return !personalPhone(content);
}
