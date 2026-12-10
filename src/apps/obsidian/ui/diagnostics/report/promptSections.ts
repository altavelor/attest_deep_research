import type {
  PromptSectionMark,
  PromptText,
  RunPromptSnapshot,
} from "@core/diagnosticsPromptTypes";
import { redactSensitiveText } from "@shared";

/** Redacts the system and the input texts of a prompt that carry section marks piece by piece and moves the marks to the new piece starts. A text whose rejoined pieces would still change under whole-text redaction loses its marks, so a mark never points into rewritten text. */
export function redactPromptSections(prompt: RunPromptSnapshot): RunPromptSnapshot {
  return {
    ...prompt,
    system: prompt.system && redactMarkedText(prompt.system),
    input: prompt.input.map(redactMarkedText),
  };
}

function redactMarkedText<T extends PromptText>(prompt: T): T {
  const { sections, ...unmarked } = prompt;
  if (!sections) return prompt;
  const starts = sections.map((mark) => mark.start);
  const pieces = [
    prompt.text.slice(0, starts[0]),
    ...starts.map((start, index) => prompt.text.slice(start, starts[index + 1])),
  ].map((piece) => redactSensitiveText(piece));
  const text = pieces.join("");
  if (redactSensitiveText(text) !== text) return unmarked as T;
  let offset = pieces[0].length;
  const moved: PromptSectionMark[] = sections.map((mark, index) => {
    const start = offset;
    offset += pieces[index + 1].length;
    return { id: mark.id, start };
  });
  return { ...prompt, text, sections: moved };
}
