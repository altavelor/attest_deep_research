import { MAX_PROVIDER_TEXT_CHARS } from "@core/web";

/** Holds the page text search providers returned with hits, evicting the least recently used once over a character budget. */
export class ProviderTextStore {
  private readonly texts = new Map<string, string>();
  private chars = 0;

  constructor(private readonly maxChars: number = MAX_PROVIDER_TEXT_CHARS) {}

  put(resultId: string, text: string): void {
    this.remove(resultId);
    if (text.length > this.maxChars) return;
    this.texts.set(resultId, text);
    this.chars += text.length;
    for (const [oldestId, oldest] of this.texts) {
      if (this.chars <= this.maxChars) break;
      this.texts.delete(oldestId);
      this.chars -= oldest.length;
    }
  }

  get(resultId: string): string | undefined {
    const text = this.texts.get(resultId);
    if (text === undefined) return undefined;
    this.texts.delete(resultId);
    this.texts.set(resultId, text);
    return text;
  }

  private remove(resultId: string): void {
    const text = this.texts.get(resultId);
    if (text === undefined) return;
    this.texts.delete(resultId);
    this.chars -= text.length;
  }
}
