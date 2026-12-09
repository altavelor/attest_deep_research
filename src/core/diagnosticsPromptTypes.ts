export const MAX_PROMPT_SYSTEM_CHARS = 32_000;

export const MAX_PROMPT_INPUT_CHARS = 16_000;

export const MAX_PROMPT_INPUT_MESSAGES = 8;

export const PROMPT_ROLES = ["system", "user", "assistant", "tool"] as const;

export type PromptRole = (typeof PROMPT_ROLES)[number];

export interface PromptText {
  text: string;
  chars: number;
  truncatedChars?: number;
}

export interface PromptInputMessage extends PromptText {
  role: PromptRole;
}

export interface PromptHistoryMark {
  messages: number;
  chars: number;
}

export interface RunPromptSnapshot {
  system: PromptText | null;
  history: PromptHistoryMark | null;
  input: PromptInputMessage[];
}
