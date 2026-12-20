import { splitStreamBlocks } from "@core/chat/streamBlocks";

export interface StreamedAnswerOptions {
  markdown: string;
  render: (markdown: string, target: HTMLElement) => Promise<unknown>;
  decorate: (root: HTMLElement) => void;
  afterTail: (tail: HTMLElement) => void;
  isCurrent: () => boolean;
}

interface Block {
  text: string;
  el: HTMLElement;
}

interface StreamState {
  blocks: Block[];
  tail: HTMLElement;
}

const BLOCK_CLASS = "markdown-rendered";
const states = new WeakMap<HTMLElement, StreamState>();

/**
 * Draws streamed Markdown into a host block by block: a block that later text cannot change is
 * rendered once and kept, so only the last, still growing block is rendered again for each frame.
 * New elements are filled off-screen and attached together, so the host never shows a gap, and a
 * render that was overtaken by a newer one leaves the host untouched.
 */
export async function renderStreamedAnswer(
  host: HTMLElement,
  options: StreamedAnswerOptions,
): Promise<void> {
  const state = stateOf(host);
  const { settled, tail } = splitStreamBlocks(options.markdown);
  let keep = 0;
  while (keep < state.blocks.length && state.blocks[keep]!.text === settled[keep]) keep += 1;
  const fresh: Block[] = settled
    .slice(keep)
    .map((text) => ({ text, el: createDiv({ cls: BLOCK_CLASS }) }));
  const nextTail = createDiv({ cls: BLOCK_CLASS });
  await Promise.all([
    ...fresh.map((block) => options.render(block.text, block.el)),
    tail ? options.render(tail, nextTail) : undefined,
  ]);
  if (!options.isCurrent()) return;

  for (const stale of state.blocks.splice(keep)) stale.el.remove();
  for (const block of fresh) {
    options.decorate(block.el);
    host.insertBefore(block.el, state.tail);
    state.blocks.push(block);
  }
  options.decorate(nextTail);
  state.tail.replaceWith(nextTail);
  state.tail = nextTail;
  options.afterTail(nextTail);
}

function stateOf(host: HTMLElement): StreamState {
  const existing = states.get(host);
  if (existing) return existing;
  const created = { blocks: [], tail: host.createDiv({ cls: BLOCK_CLASS }) };
  states.set(host, created);
  return created;
}
