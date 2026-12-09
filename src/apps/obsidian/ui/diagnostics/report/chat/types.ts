import type { PromptHistoryMark, PromptRole } from "@core/diagnosticsPromptTypes";
import type {
  RunSettingsSnapshot,
  SettingsField,
  SettingsValues,
} from "@core/diagnosticsSettingsTypes";
import type { RunFlow } from "../types";

export interface ChatDiagnosticReport {
  schemaVersion: 1;
  title: string;
  stats: ChatStats;
  coverage: ChatCoverage;
  systemPrompts: SystemPromptEntry[];
  repeated: RepeatedProblem[];
  stream: StreamItem[];
}

export interface ChatStats {
  turns: number;
  withDiagnostics: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  errors: number;
  warnings: number;
  compactions: number;
  byMode: Record<string, number>;
  byModel: Record<string, number>;
}

export interface ChatCoverage {
  turnsWithoutDiagnostics: number[];
  recordedFrom: string | null;
  journalOmitted: number;
  turnsWithoutPrompt: number[];
}

export interface SystemPromptEntry {
  mode: string;
  firstTurn: number;
  text: string;
  chars: number;
  truncatedChars?: number;
}

export interface PromptChange {
  added: string[];
  same: number;
  removed: number;
  truncated: boolean;
}

export interface InputChange {
  role: PromptRole;
  chars: number;
  truncatedChars?: number;
  first: boolean;
  change: PromptChange;
}

export interface TurnPrompt {
  history: PromptHistoryMark | null;
  systemChange: PromptChange | null;
  input: InputChange[];
}

export interface RepeatedProblem {
  code: string;
  title: string;
  severity: "error" | "warning" | "info";
  turns: number[];
}

export interface SettingChange {
  field: SettingsField;
  from: string | null;
  to: string | null;
  during?: string;
}

export type StreamItem = BaselineItem | SettingsItem | CompactionItem | TurnItem;

export interface BaselineItem {
  kind: "baseline";
  at: string;
  values: SettingsValues;
}

export interface SettingsItem {
  kind: "settings";
  at: string;
  changes: SettingChange[];
}

export interface CompactionItem {
  kind: "compaction";
  at: string;
  compactedCount: number;
  automatic: boolean;
  fromMarker: boolean;
}

export type TurnStatus =
  "completed" | "failed" | "cancelled" | "replaced" | "running" | "interrupted" | "no-diagnostics";

export interface TurnItem {
  kind: "turn";
  number: number;
  at: string;
  question: string;
  status: TurnStatus;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  errors: number;
  warnings: number;
  mode: string | null;
  model: string | null;
  settings: RunSettingsSnapshot | null;
  during: SettingChange[];
  prompt: TurnPrompt | null;
  flows: RunFlow[];
}
