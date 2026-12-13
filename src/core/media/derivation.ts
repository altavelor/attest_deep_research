import { ARTIFACT_LIMITS, isRecord } from "./artifactGuards";
import { DERIVE_OPERATIONS, type DerivedFigure } from "./blockTypes";

const PAIR_OPERATIONS: ReadonlySet<string> = new Set([
  "difference",
  "percent-change",
  "ratio",
  "scale",
]);
const SCALE_FACTORS: ReadonlySet<number> = new Set([100, 1000, 1000000, 0.01, 0.001]);
export const MAX_DERIVATION_INPUTS = 8;
const MIN_INPUTS = 2;
const DEFAULT_DECIMALS = 2;
const FRACTIONLESS_MAGNITUDE = 1e15;

interface Computation {
  result: number;
  expression: string;
}

/** Tells whether a value names a known operation with the right count of finite inputs. */
export function isDerivedFigure(value: unknown): value is DerivedFigure {
  if (!isRecord(value) || !(DERIVE_OPERATIONS as readonly unknown[]).includes(value.op)) {
    return false;
  }
  const { inputs } = value;
  const maximum = PAIR_OPERATIONS.has(value.op as string) ? MIN_INPUTS : MAX_DERIVATION_INPUTS;
  return (
    Array.isArray(inputs) &&
    inputs.length >= MIN_INPUTS &&
    inputs.length <= maximum &&
    Array.from(inputs).every((input) => Number.isFinite(input))
  );
}

/**
 * Computes a derived figure, rounded half away from zero, with the line that shows its working.
 * Returns null for a malformed figure, a zero divisor, an unlisted scale factor, a non-finite
 * result or a working longer than one calculation line.
 */
export function deriveValue(
  figure: DerivedFigure,
  decimals: number = DEFAULT_DECIMALS,
): { value: number; line: string } | null {
  if (!isDerivedFigure(figure)) return null;
  const computed = compute(figure);
  if (!computed || !Number.isFinite(computed.result)) return null;
  const places = Number.isInteger(decimals) && decimals >= 0 ? decimals : DEFAULT_DECIMALS;
  const value = roundHalfAway(computed.result, Math.min(places, ARTIFACT_LIMITS.decimals));
  const line = `${computed.expression} = ${value < 0 ? `−${-value}` : value}`;
  return line.length <= ARTIFACT_LIMITS.calculationLineLength ? { value, line } : null;
}

function compute({ op, inputs }: DerivedFigure): Computation | null {
  const [a, b] = inputs as [number, number];
  const shown = inputs.map((input) => (input < 0 ? `(−${-input})` : String(input)));
  const [first, second] = shown;
  const { units, scale } = decimalUnits(inputs);
  const [unitA, unitB] = units as [number, number];
  const unitSum = () => units.reduce((total, unit) => total + unit, 0);
  switch (op) {
    case "difference":
      return { result: (unitB - unitA) / scale, expression: `${second} − ${first}` };
    case "percent-change":
      if (a === 0) return null;
      return {
        result: ((unitB - unitA) * 100) / unitA,
        expression: `(${second} − ${first}) ÷ ${first} × 100`,
      };
    case "ratio":
      if (b === 0) return null;
      return { result: a / b, expression: `${first} ÷ ${second}` };
    case "scale":
      if (!SCALE_FACTORS.has(b)) return null;
      return { result: a * b, expression: `${first} × ${second}` };
    case "sum":
      return { result: unitSum() / scale, expression: shown.join(" + ") };
    case "average":
      return {
        result: unitSum() / (scale * inputs.length),
        expression: `(${shown.join(" + ")}) ÷ ${inputs.length}`,
      };
    case "product":
      return {
        result: inputs.reduce((total, input) => total * input, 1),
        expression: shown.join(" × "),
      };
  }
}

/**
 * Scales the inputs to integers by their largest decimal-place count, so that adding and
 * subtracting them leaves no binary noise before the single division. Inputs too large for exact
 * integers keep a scale of one.
 */
function decimalUnits(inputs: readonly number[]): { units: readonly number[]; scale: number } {
  const scale = 10 ** Math.max(...inputs.map(decimalPlaces));
  const units = inputs.map((input) => Math.round(input * scale));
  const reach = units.reduce((total, unit) => total + Math.abs(unit), 0);
  return Number.isSafeInteger(reach) ? { units, scale } : { units: inputs, scale: 1 };
}

function decimalPlaces(value: number): number {
  const [mantissa, exponent = "0"] = String(value).split("e");
  return Math.max(0, (mantissa!.split(".")[1]?.length ?? 0) - Number(exponent));
}

/** Rounds on the shortest decimal form, so binary noise does not turn a half downwards. */
function roundHalfAway(value: number, decimals: number): number {
  const magnitude = Number(Math.abs(value).toPrecision(15));
  if (magnitude >= FRACTIONLESS_MAGNITUDE) return value;
  const [mantissa, exponent = "0"] = String(magnitude).split("e");
  const scaled = Math.round(Number(`${mantissa}e${Number(exponent) + decimals}`));
  const rounded = Number(`${scaled}e-${decimals}`);
  return value < 0 && rounded !== 0 ? -rounded : rounded;
}
