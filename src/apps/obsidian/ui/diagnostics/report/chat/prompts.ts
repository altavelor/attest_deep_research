import type { PromptInputMessage, PromptText } from "@core/diagnosticsPromptTypes";
import { contentLines, lineDelta } from "./promptDelta";
import type { InputChange, PromptChange, SystemPromptEntry, TurnItem, TurnPrompt } from "./types";

interface KeptPrompt {
  system: { text: string; truncated: boolean } | null;
  input: readonly PromptInputMessage[];
}

export interface AppliedPrompts {
  turns: TurnItem[];
  systemPrompts: SystemPromptEntry[];
  turnsWithoutPrompt: number[];
}

const DEEP_RESEARCH_MODE = "deep-research";

/**
 * Sets the prompt change of every turn against the previous turn of the same mode and lists
 * each mode's system prompt once, at its first turn. Returns new turn items and leaves the given ones untouched.
 */
export function applyPrompts(turns: readonly TurnItem[]): AppliedPrompts {
  const kept = new Map<string, KeptPrompt>();
  const systemPrompts: SystemPromptEntry[] = [];
  const turnsWithoutPrompt: number[] = [];
  const applied = turns.map((turn) => {
    const snapshot = turn.flows.at(-1)?.prompt ?? null;
    if (!snapshot) {
      if (turn.flows.length > 0 && turn.mode !== DEEP_RESEARCH_MODE) {
        turnsWithoutPrompt.push(turn.number);
      }
      return { ...turn, prompt: null };
    }
    const mode = modeKeyOf(turn.mode);
    const before = kept.get(mode) ?? { system: null, input: [] };
    const system = snapshot.system;
    let systemChange: PromptChange | null = null;
    if (system && !before.system) systemPrompts.push(entryOf(mode, turn.number, system));
    else if (system && before.system && system.text !== before.system.text) {
      systemChange = {
        ...lineDelta(before.system.text, system.text),
        truncated: before.system.truncated || isTruncated(system),
      };
    }
    const prompt: TurnPrompt = {
      history: snapshot.history ? { ...snapshot.history } : null,
      systemChange,
      input: snapshot.input.map((message, index) => inputChangeOf(message, before.input[index])),
    };
    kept.set(mode, {
      system: system ? { text: system.text, truncated: isTruncated(system) } : before.system,
      input: snapshot.input.length > 0 ? snapshot.input : before.input,
    });
    return { ...turn, prompt };
  });
  return { turns: applied, systemPrompts, turnsWithoutPrompt };
}

function modeKeyOf(mode: string | null): string {
  if (mode === "instant-fallback") return "instant";
  return mode ?? "unknown";
}

function isTruncated(text: PromptText): boolean {
  return text.truncatedChars !== undefined;
}

function entryOf(mode: string, firstTurn: number, system: PromptText): SystemPromptEntry {
  return {
    mode,
    firstTurn,
    text: system.text,
    chars: system.chars,
    ...(system.truncatedChars !== undefined ? { truncatedChars: system.truncatedChars } : {}),
  };
}

function inputChangeOf(
  message: PromptInputMessage,
  previous: PromptInputMessage | undefined,
): InputChange {
  const comparable = previous?.role === message.role ? previous : undefined;
  const change: PromptChange = comparable
    ? {
        ...lineDelta(comparable.text, message.text),
        truncated: isTruncated(comparable) || isTruncated(message),
      }
    : { added: contentLines(message.text), same: 0, removed: 0, truncated: isTruncated(message) };
  return {
    role: message.role,
    chars: message.chars,
    ...(message.truncatedChars !== undefined ? { truncatedChars: message.truncatedChars } : {}),
    first: !comparable,
    change,
  };
}
