/**
 * Remembers, for one chat view, which finished runs the user expanded and which Thinking
 * blocks they opened, so a full re-render restores them. Nothing is persisted.
 */
export class WorkflowUiStore {
  private readonly expanded = new Set<string>();
  private readonly openThinking = new Set<string>();

  isExpanded(scopeId: string): boolean {
    return this.expanded.has(scopeId);
  }

  setExpanded(scopeId: string, open: boolean): void {
    if (open) this.expanded.add(scopeId);
    else this.expanded.delete(scopeId);
  }

  isThinkingOpen(thinkingId: string): boolean {
    return this.openThinking.has(thinkingId);
  }

  setThinkingOpen(thinkingId: string, open: boolean): void {
    if (open) this.openThinking.add(thinkingId);
    else this.openThinking.delete(thinkingId);
  }

  clear(): void {
    this.expanded.clear();
    this.openThinking.clear();
  }
}
