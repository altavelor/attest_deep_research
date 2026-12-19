import { nextRevealFront, revealBoundary, TAIL_CHARS } from "@core/chat/answerReveal";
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
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Paces the text of one streaming assistant message: it keeps a reveal front that advances with the
 * clock and reports the visible prefix and how far the fading tail has settled. With reduced motion
 * it reveals nothing and the answer shows whole.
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
    if (message.role !== "assistant" || message.answer) {
      if (this.state?.key === key) this.state = undefined;
      return undefined;
    }
    const content = messageMarkdownContent(message);
    const total = content.length;
    const previous = this.state?.key === key ? this.state : undefined;
    const front = previous ? nextRevealFront(previous.front, total, now - previous.at) : total;
    this.state = { key, front, at: now, total };
    return {
      text: content.slice(0, revealBoundary(content, Math.floor(Math.min(front, total)))),
      fadeOffset: Math.max(0, front - total),
    };
  }

  pending(): boolean {
    return this.state !== undefined && this.state.front < this.state.total + TAIL_CHARS;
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
