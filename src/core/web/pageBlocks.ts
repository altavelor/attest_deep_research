export const MAX_BOT_CHECK_CHARS = 600;

const BOT_CHECK_PHRASES = [
  "setting cookie",
  "подтвердите, что вы не робот",
  "запросы похожи на запросы робота",
  "verify you are human",
  "checking your browser",
  "enable javascript and cookies to continue",
];

export function isBotCheckPage(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length > MAX_BOT_CHECK_CHARS) return false;

  const lowercase = trimmed.toLowerCase();
  return BOT_CHECK_PHRASES.some((phrase) => lowercase.includes(phrase));
}
