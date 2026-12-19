/**
 * Remembers, for one chat view, which finished runs the user expanded and which Thinking
 * blocks they opened, so a full re-render restores them, and which run's summary the user just
 * toggled so that render can keep focus and scroll position. Nothing is persisted.
 */
export class WorkflowUiStore {
  private readonly expanded = new Set<string>();
  private readonly openThinking = new Set<string>();
  private toggled: string | undefined;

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

  markToggled(scopeId: string): void {
    this.toggled = scopeId;
  }

  toggledScope(): string | undefined {
    return this.toggled;
  }

  clearToggled(): void {
    this.toggled = undefined;
  }

  clear(): void {
    this.toggled = undefined;
    this.expanded.clear();
    this.openThinking.clear();
  }
}
