const PREFIXES = "PROP|MR|WO|QT|CTR|AST|INV|INS|APR";
const IN_BRACKETS = new RegExp(` ?\\((?:${PREFIXES})-\\d+(?: v\\d+)?\\)`, "g");
const BARE = new RegExp(`\\b(?:${PREFIXES})-\\d+(?: v\\d+)?(?: · )?`, "g");

/**
 * Record numbers (PROP-000001, MR-, WO-, QT-, CTR-, AST-, INV-, INS-, APR-) stay
 * on records but are never shown. Older stored text (timeline entries,
 * notifications, reminders) still carries them, so it passes through here.
 */
export function withoutRecordNumbers(text: string): string {
  return text
    .replace(IN_BRACKETS, "")
    .replace(BARE, "")
    .replace(/(?: · )+$/, "")
    .trim();
}
