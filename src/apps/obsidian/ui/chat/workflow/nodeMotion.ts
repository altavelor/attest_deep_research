import type { WorkflowUiStore } from "./WorkflowUiStore";

export const NODE_ENTER_MS = 900;
export const DETAIL_ENTER_MS = 400;

export interface Entrance {
  elapsedMs: number;
}

/**
 * Tells a timeline render which parts are entering. A part enters when its key is first seen during a
 * live run and keeps entering for a window, reporting how much of that window has passed so a rebuilt
 * element can continue its animation in place. The first render of a run only records what is already shown.
 */
export class NodeMotion {
  constructor(
    private readonly log: Map<string, number> | undefined,
    private readonly baseline: boolean,
  ) {}

  entrance(key: string, windowMs = NODE_ENTER_MS): Entrance | null {
    const { log } = this;
    if (!log) return null;
    const now = performance.now();
    const first = log.get(key);
    if (first === undefined) {
      log.set(key, this.baseline ? Number.NEGATIVE_INFINITY : now);
      return this.baseline ? null : { elapsedMs: 0 };
    }
    const elapsedMs = now - first;
    return elapsedMs < windowMs ? { elapsedMs } : null;
  }
}

export function createNodeMotion(
  store: WorkflowUiStore | undefined,
  scopeId: string,
  phase: string,
): NodeMotion {
  const existing = store?.entranceLog(scopeId);
  if (existing) return new NodeMotion(existing, false);
  if (!store || phase !== "streaming") return new NodeMotion(undefined, false);
  return new NodeMotion(store.openEntranceLog(scopeId), true);
}

/** Starts the entrance log of a run that is being watched live, unless one exists, so parts that appear later may enter. */
export function openLiveLog(store: WorkflowUiStore | undefined, scopeId: string): void {
  if (store && !store.entranceLog(scopeId)) store.openEntranceLog(scopeId);
}

/** Marks a rebuilt node as entering and returns its entrance so labels inside it can continue the same animation. */
export function enterNode(node: HTMLElement, entrance: Entrance | null): Entrance | null {
  if (!entrance) return null;
  node.classList.add("attest-chat__workflow-node--enter");
  node.style.setProperty("--attest-enter-elapsed", `${Math.round(entrance.elapsedMs)}ms`);
  return entrance;
}
