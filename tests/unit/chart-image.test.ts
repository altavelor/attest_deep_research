// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chartImage } from "@apps/obsidian/ui/chat/artifacts/chartImage";
import { installObsidianDomHelpers, resetDom } from "../support/domHarness";

describe("chartImage", () => {
  beforeEach(() => installObsidianDomHelpers());

  afterEach(() => {
    vi.restoreAllMocks();
    resetDom();
  });

  it("draws the titled chart with the computed theme colours inlined", async () => {
    document.body.innerHTML =
      "<style>.bar { fill: rgb(1, 2, 3); } figure { background-color: rgb(4, 5, 6); }</style>" +
      '<figure><svg viewBox="0 0 300 100"><rect class="bar"></rect></svg></figure>';
    let source = "";
    vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (
      this: HTMLImageElement,
      value: string,
    ) {
      source = decodeURIComponent(value);
      this.onload?.(new Event("load"));
    });
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    const png = new Blob(["png"], { type: "image/png" });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(png));

    await expect(chartImage(document.querySelector("svg")!, "Rates <2026>")).resolves.toBe(png);

    expect(source).toContain("Rates &lt;2026&gt;");
    expect(source).toContain('fill="rgb(1, 2, 3)"');
    expect(source).toContain('fill="rgb(4, 5, 6)"');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 664, 320);
  });
});
