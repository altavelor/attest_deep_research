import { startChatProfileProbes } from "@adapters/settings";

describe("chat profile probes", () => {
  it("starts tool, Responses and vision probes concurrently and publishes results independently", async () => {
    let resolveTools!: (value: { calls: boolean }) => void;
    let resolveResponses!: (value: { responses: boolean }) => void;
    const tools = new Promise<{ calls: boolean }>((resolve) => (resolveTools = resolve));
    const responses = new Promise<{ responses: boolean }>(
      (resolve) => (resolveResponses = resolve),
    );
    let resolveVision!: (value: { supported: boolean }) => void;
    const vision = new Promise<{ supported: boolean }>((resolve) => (resolveVision = resolve));
    const published: string[] = [];

    startChatProfileProbes({
      probeTools: () => tools,
      probeResponses: () => responses,
      probeVision: () => vision,
      onTools: () => {
        published.push("tools");
      },
      onResponses: () => {
        published.push("responses");
      },
      onVision: () => {
        published.push("vision");
      },
    });

    expect(published).toEqual([]);
    resolveVision({ supported: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(published).toEqual(["vision"]);
    resolveTools({ calls: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(published).toEqual(["vision", "tools"]);

    resolveResponses({ responses: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(published).toEqual(["vision", "tools", "responses"]);
  });
});
