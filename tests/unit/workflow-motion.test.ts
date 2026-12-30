// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import {
  createWaveLabel,
  phaseDelay,
  wavePhaseDelays,
} from "@apps/obsidian/ui/chat/workflow/motion";
import { installObsidianDomHelpers } from "../support/domHarness";

describe("workflow motion", () => {
  it("anchors each repeat and wraps signed phase offsets", () => {
    expect(phaseDelay(1250, 3000)).toBe("-500ms");
    expect(phaseDelay(1250, 4250)).toBe(phaseDelay(1250, 3000));
    expect(phaseDelay(1250, 3000, -100)).toBe("-600ms");
    expect(phaseDelay(1250, 0, 100)).toBe("-1150ms");
  });

  it("staggers short and long labels across a single wave cycle", () => {
    expect(wavePhaseDelays(8, 0)).toEqual([
      "-0ms",
      "-1190ms",
      "-1080ms",
      "-970ms",
      "-860ms",
      "-750ms",
      "-640ms",
      "-530ms",
    ]);
    const long = wavePhaseDelays(40, 0);
    expect(long).toHaveLength(40);
    expect(long.slice(1, 5)).toEqual(["-1276ms", "-1253ms", "-1229ms", "-1205ms"]);
    expect(long.at(-1)).toBe("-374ms");
  });

  it("names the whole label and hides the animated characters from assistive technology", () => {
    installObsidianDomHelpers();
    const parent = document.createElement("div");
    const label = createWaveLabel(parent, "A B", "heading");
    const characters = [...label.querySelectorAll("span")];

    expect(parent.firstElementChild).toBe(label);
    expect([...label.classList]).toEqual(["attest-chat__wave", "heading"]);
    expect(label.getAttribute("aria-label")).toBe("A B");
    expect(characters.map((character) => character.textContent)).toEqual(["A", "\u00a0", "B"]);
    expect(characters.every((character) => character.getAttribute("aria-hidden") === "true")).toBe(
      true,
    );

    const plain = createWaveLabel(parent, "بحث", "heading", "ar-SA");
    expect(plain.querySelector("span")).toBeNull();
    expect([...plain.classList]).toEqual(["heading"]);
    expect(plain.textContent).toBe("بحث");
    expect(plain.getAttribute("dir")).toBe("auto");
  });
});
