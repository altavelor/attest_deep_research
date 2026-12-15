/** Reads the id of the chat model profile that reads loaded pages from untrusted saved data; none when it is not a text. */
export function readPageReaderModel(value: unknown): { pageReaderModelProfileId?: string } {
  const id = typeof value === "string" ? value.trim() : "";
  return id ? { pageReaderModelProfileId: id } : {};
}
