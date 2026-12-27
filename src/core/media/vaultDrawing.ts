export const VAULT_DRAWING_LIMITS = {
  maxEdge: 2048,
  maxPaths: 32,
  maxPathChars: 2048,
  maxLabels: 16,
  maxLabelChars: 160,
} as const;

const PATH_DATA = /^[Mm][MmZzLlHhVvCcSsQqTtAa0-9+., -]*$/;
const PAINT = /^(?:none|#[0-9a-f]{6})$/i;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function edge(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= VAULT_DRAWING_LIMITS.maxEdge
  );
}

function position(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= limit;
}

function pathElement(value: unknown): string | undefined {
  if (!record(value)) return undefined;
  const { d, fill = "#000000", stroke = "none", strokeWidth = 1 } = value;
  if (
    typeof d !== "string" ||
    d.length < 2 ||
    d.length > VAULT_DRAWING_LIMITS.maxPathChars ||
    !PATH_DATA.test(d) ||
    /[0-9]{7}/.test(d) ||
    typeof fill !== "string" ||
    !PAINT.test(fill) ||
    typeof stroke !== "string" ||
    !PAINT.test(stroke) ||
    !position(strokeWidth, 64)
  )
    return undefined;
  return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
}

function labelElement(value: unknown, width: number, height: number): string | undefined {
  if (!record(value)) return undefined;
  const { x, y, text } = value;
  if (
    !position(x, width) ||
    !position(y, height) ||
    typeof text !== "string" ||
    text.length < 1 ||
    text.length > VAULT_DRAWING_LIMITS.maxLabelChars ||
    [...text].some((char) => char.charCodeAt(0) < 32)
  )
    return undefined;
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<text x="${x}" y="${y}" font-family="sans-serif" font-size="16">${escaped}</text>`;
}

/** Compiles bounded drawing data into a standalone SVG with only static paths and text. */
export function renderVaultDrawing(value: unknown): string | undefined {
  if (!record(value)) return undefined;
  const { width, height, paths, labels = [] } = value;
  if (
    !edge(width) ||
    !edge(height) ||
    !Array.isArray(paths) ||
    paths.length < 1 ||
    paths.length > VAULT_DRAWING_LIMITS.maxPaths ||
    !Array.isArray(labels) ||
    labels.length > VAULT_DRAWING_LIMITS.maxLabels
  )
    return undefined;
  const elements = [
    ...paths.map(pathElement),
    ...labels.map((label) => labelElement(label, width, height)),
  ];
  if (elements.includes(undefined)) return undefined;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${elements.join("")}</svg>`;
}
