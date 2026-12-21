import { encodePng } from "./pngEncode";

export interface VisionProbeColor {
  name: string;
  rgb: readonly [number, number, number];
}

export const VISION_PROBE_COLORS: readonly VisionProbeColor[] = [
  { name: "red", rgb: [220, 30, 30] },
  { name: "green", rgb: [30, 160, 50] },
  { name: "blue", rgb: [30, 70, 220] },
  { name: "yellow", rgb: [245, 225, 30] },
  { name: "orange", rgb: [245, 140, 20] },
  { name: "purple", rgb: [140, 50, 170] },
  { name: "black", rgb: [10, 10, 10] },
  { name: "white", rgb: [250, 250, 250] },
];

const PROBE_SIZE = 64;
const QUADRANTS = 4;

export interface VisionProbe {
  png: Uint8Array;
  expected: string[];
  prompt: string;
}

/**
 * Builds a 64 by 64 picture of four coloured quadrants and the question that
 * asks for their colours in reading order. Colours are drawn independently, so
 * a blind guess of all four is right with probability 1/4096.
 */
export function createVisionProbe(random: () => number): VisionProbe {
  const colors = Array.from({ length: QUADRANTS }, () => {
    const index = Math.floor(random() * VISION_PROBE_COLORS.length);
    return VISION_PROBE_COLORS[Math.min(VISION_PROBE_COLORS.length - 1, Math.max(0, index))];
  });
  const half = PROBE_SIZE / 2;
  const rgb = new Uint8Array(PROBE_SIZE * PROBE_SIZE * 3);
  for (let y = 0; y < PROBE_SIZE; y += 1) {
    for (let x = 0; x < PROBE_SIZE; x += 1) {
      const color = colors[(y >= half ? 2 : 0) + (x >= half ? 1 : 0)];
      rgb.set(color.rgb, (y * PROBE_SIZE + x) * 3);
    }
  }
  const palette = VISION_PROBE_COLORS.map((color) => color.name).join(", ");
  return {
    png: encodePng(PROBE_SIZE, PROBE_SIZE, rgb),
    expected: colors.map((color) => color.name),
    prompt: `The image is split into four equal quadrants, each filled with one flat colour from this list: ${palette}. Name the colour of the top-left, top-right, bottom-left and bottom-right quadrant, in that order. Answer with four colour words separated by commas and nothing else.`,
  };
}

/**
 * True when the colour words of the reply, in order, are exactly the expected
 * ones. Other words are ignored, so a sentence around the answer is accepted
 * but a list of extra colours is not.
 */
export function checkVisionReply(reply: string, expected: readonly string[]): boolean {
  const known = new Set(VISION_PROBE_COLORS.map((color) => color.name));
  const found = (reply.toLowerCase().match(/\p{L}+/gu) ?? []).filter((word) => known.has(word));
  return found.length === expected.length && found.every((word, index) => word === expected[index]);
}
