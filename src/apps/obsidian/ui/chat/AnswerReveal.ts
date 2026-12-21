import { drainSpeed, nextRevealFront, revealBoundary, TAIL_CHARS } from "@core/chat/answerReveal";
import { type ChatDisplayMessage, messageMarkdownContent } from "@core/conversation";

export interface AnswerRevealView {
  text: string;
  fadeOffset: number;
}

export interface AnswerRevealOptions {
  reducedMotion?: () => boolean;
}

interface RevealState {
  key: string;
  front: number;
  at: number;
  total: number;
  drainCps: number | undefined;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Paces the text of one streaming assistant message: it keeps a reveal front that advances with the
 * clock and reports the visible prefix and how far the fading tail has settled. When the run ends
 * it keeps going at a faster pace until the front reaches the end. With reduced motion it reveals
 * nothing and the answer shows whole.
 */
export class AnswerReveal {
  private state: RevealState | undefined;
  private readonly reducedMotion: () => boolean;

  constructor(options: AnswerRevealOptions = {}) {
    this.reducedMotion = options.reducedMotion ?? prefersReducedMotion;
  }

  view(message: ChatDisplayMessage, now: number): AnswerRevealView | undefined {
    if (this.reducedMotion()) {
      this.state = undefined;
      return undefined;
    }
    const key = revealKey(message);
    const previous = this.state?.key === key ? this.state : undefined;
    const content = messageMarkdownContent(message);
    const total = content.length;
    let drainCps = previous?.drainCps;
    if (
      message.answer &&
      previous &&
      drainCps === undefined &&
      previous.front < total + TAIL_CHARS
    ) {
      drainCps = drainSpeed(total + TAIL_CHARS - previous.front);
    }
    if (message.role !== "assistant" || (message.answer && drainCps === undefined)) {
      if (previous) this.state = undefined;
      return undefined;
    }
    const front = previous
      ? nextRevealFront(previous.front, total, now - previous.at, drainCps)
      : total;
    this.state = { key, front, at: now, total, drainCps };
    return {
      text: content.slice(0, revealBoundary(content, Math.floor(Math.min(front, total)))),
      fadeOffset: Math.max(0, front - total),
    };
  }

  pending(): boolean {
    return this.state !== undefined && this.state.front < this.state.total + TAIL_CHARS;
  }

  /** Lets an unfinished reveal run to its end at a faster pace; with nothing left to reveal it clears. */
  beginDrain(): void {
    if (this.state && this.pending()) {
      this.state.drainCps = drainSpeed(this.state.total + TAIL_CHARS - this.state.front);
    } else {
      this.state = undefined;
    }
  }

  draining(): boolean {
    return this.state?.drainCps !== undefined && this.pending();
  }

  /** Reports once that a drain has reached the end, and clears the reveal. */
  settleDrain(): boolean {
    if (this.state?.drainCps === undefined || this.pending()) return false;
    this.state = undefined;
    return true;
  }

  clear(): void {
    this.state = undefined;
  }
}

function revealKey(message: ChatDisplayMessage): string {
  return message.id ?? message.createdAt;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}
