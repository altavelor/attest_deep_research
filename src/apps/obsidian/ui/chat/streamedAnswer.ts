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
  busy: boolean;
  queued: StreamedAnswerOptions | null;
}

const BLOCK_CLASS = "markdown-rendered";
const states = new WeakMap<HTMLElement, StreamState>();

/**
 * Draws streamed Markdown into a host block by block: a block that later text cannot change is
 * rendered once and kept, so only the last, still growing block is rendered again for each frame.
 * New elements are filled off-screen and attached together, so the host never shows a gap. One
 * render runs per host at a time and every finished render is published; requests that arrive
 * meanwhile collapse into the newest one, which runs next, so a slow render cannot starve the
 * display or pile up parallel work. A render whose host has left the page publishes nothing.
 */
export async function renderStreamedAnswer(
  host: HTMLElement,
  options: StreamedAnswerOptions,
): Promise<void> {
  const state = stateOf(host);
  if (state.busy) {
    state.queued = options;
    return;
  }
  state.busy = true;
  try {
    let next: StreamedAnswerOptions | null = options;
    while (next) {
      state.queued = null;
      await renderOnce(host, state, next);
      next = state.queued;
    }
  } finally {
    state.busy = false;
    state.queued = null;
  }
}

async function renderOnce(
  host: HTMLElement,
  state: StreamState,
  options: StreamedAnswerOptions,
): Promise<void> {
  const { settled, tail } = splitStreamBlocks(options.markdown);
  let keep = 0;
  while (keep < state.blocks.length && state.blocks[keep].text === settled[keep]) keep += 1;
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
  const created: StreamState = {
    blocks: [],
    tail: host.createDiv({ cls: BLOCK_CLASS }),
    busy: false,
    queued: null,
  };
  states.set(host, created);
  return created;
}
