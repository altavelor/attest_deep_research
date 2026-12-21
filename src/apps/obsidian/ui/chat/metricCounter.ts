const EASE_MS = 120;
const SNAP_DISTANCE = 0.5;

export interface MetricCounter {
  setTarget(value: number): void;
  snap(value: number): void;
  settled(): boolean;
  step(dtMs: number): boolean;
  dispose(): void;
}

/**
 * Eases a number shown in a text node toward its target, one step per frame.
 * The node is written only when the rounded value changes; an instant counter
 * writes its target at once, and `snap` jumps to a value without easing.
 */
export function createMetricCounter(
  textNode: Text,
  format: (value: number) => string,
  options: { instant?: boolean; easeMs?: number } = {},
): MetricCounter {
  let shown = 0;
  let target = 0;
  let disposed = false;
  let writtenValue = Number.NaN;

  const write = (): void => {
    const rounded = Math.round(shown);
    if (rounded === writtenValue) return;
    writtenValue = rounded;
    textNode.data = format(rounded);
  };
  write();

  return {
    setTarget(value) {
      if (disposed || !Number.isFinite(value)) return;
      target = value;
      if (options.instant) {
        shown = value;
        write();
      }
    },
    snap(value) {
      if (disposed || !Number.isFinite(value)) return;
      shown = value;
      target = value;
      write();
    },
    settled: () => shown === target,
    step(dtMs) {
      if (disposed || shown === target) return false;
      const factor = 1 - Math.exp(-Math.max(0, dtMs) / (options.easeMs ?? EASE_MS));
      shown += (target - shown) * factor;
      if (Math.abs(target - shown) < SNAP_DISTANCE) shown = target;
      write();
      return shown !== target;
    },
    dispose() {
      disposed = true;
    },
  };
}
