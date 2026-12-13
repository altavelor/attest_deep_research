export const DERIVE_OPERATIONS = [
  "difference",
  "percent-change",
  "ratio",
  "sum",
  "average",
  "product",
  "scale",
] as const;
export const METRIC_TONES = ["good", "bad", "neutral"] as const;
export const TIMELINE_DATE = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u;
export const MIN_TIMELINE_ITEMS = 2;
export const MIN_TABLE_COLUMNS = 2;

export type DeriveOperation = (typeof DERIVE_OPERATIONS)[number];
export type MetricTone = (typeof METRIC_TONES)[number];

export interface DerivedFigure {
  op: DeriveOperation;
  inputs: number[];
}

export interface CalculationNote {
  lines: string[];
}

export interface MetricDelta {
  value: number;
  unit?: string;
  text?: string;
  tone: MetricTone;
}

export interface MetricItem {
  label: string;
  value: number;
  decimals?: number;
  unit?: string;
  delta?: MetricDelta;
  note?: string;
  current?: boolean;
}

export interface TimelineItem {
  at: string;
  title: string;
  detail?: string;
}

export interface TableColumn {
  label: string;
  numeric?: boolean;
}

interface BlockHeading {
  title: string;
  subtitle?: string;
  citationIds?: string[];
}

export interface MetricsArtifact extends BlockHeading {
  type: "metrics";
  id: string;
  items: MetricItem[];
  calculation?: CalculationNote;
}

export interface TimelineArtifact extends BlockHeading {
  type: "timeline";
  id: string;
  items: TimelineItem[];
}

export interface TableArtifact extends BlockHeading {
  type: "table";
  id: string;
  columns: TableColumn[];
  rows: (string | number)[][];
  barColumn?: number;
  calculation?: CalculationNote;
}

export type MetricDeltaInput = Omit<MetricDelta, "value"> & { value: number | DerivedFigure };

export type MetricItemInput = Omit<MetricItem, "value" | "delta"> & {
  value: number | DerivedFigure;
  delta?: MetricDeltaInput;
};

export type MetricsInput = Omit<MetricsArtifact, "id" | "calculation" | "items"> & {
  items: MetricItemInput[];
};

export type TimelineInput = Omit<TimelineArtifact, "id">;

export type TableInput = Omit<TableArtifact, "id" | "calculation" | "rows"> & {
  rows: (string | number | DerivedFigure)[][];
};

export type BlockInput = MetricsInput | TimelineInput | TableInput;
