import { ProviderTextStore } from "@adapters/research-tools/ProviderTextStore";

describe("ProviderTextStore", () => {
  it("evicts the least recently used text once the character budget is exceeded", () => {
    const store = new ProviderTextStore(24_000);
    const text = (letter: string) => letter.repeat(12_000);

    store.put("first", text("a"));
    store.put("second", text("b"));
    expect(store.get("first")).toBe(text("a"));
    store.put("third", text("c"));

    expect([store.get("first"), store.get("second"), store.get("third")]).toEqual([
      text("a"),
      undefined,
      text("c"),
    ]);
  });
});
