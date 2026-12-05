import { isBotCheckPage, MAX_BOT_CHECK_CHARS } from "@core/web";

it("matches only short pages containing one of the bot check phrases", () => {
  expect(MAX_BOT_CHECK_CHARS).toBe(600);
  const phrases = [
    "setting cookie",
    "подтвердите, что вы не робот",
    "запросы похожи на запросы робота",
    "verify you are human",
    "checking your browser",
    "enable javascript and cookies to continue",
  ];

  for (const phrase of phrases) {
    expect(isBotCheckPage(phrase.toUpperCase()), phrase).toBe(true);
  }
  const shortPage = "Dialogue begins with ‘checking your browser’.".padEnd(
    MAX_BOT_CHECK_CHARS,
    ".",
  );
  expect(isBotCheckPage(` \n${shortPage}\t `)).toBe(true);
  expect(isBotCheckPage(`${shortPage}.`)).toBe(false);
  expect(isBotCheckPage("An ordinary short page.")).toBe(false);
});
