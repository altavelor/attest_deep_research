interface OpenTagRun<T> {
  name: string;
  depth: number;
  parent?: OpenTagRun<T>;
  previous?: OpenTagRun<T>;
  value?: T;
}

type OnClose<T> = (value: T, matched: boolean) => void;

/** Matches closing tags iteratively and coalesces consecutive untracked openings of the same tag. */
export class OpenTags<T = never> {
  private top?: OpenTagRun<T>;
  private readonly byName = new Map<string, OpenTagRun<T>>();

  add(name: string, value?: T): void {
    if (value === undefined && this.top?.name === name && this.top.value === undefined) {
      this.top.depth += 1;
      return;
    }
    const run = { name, depth: 1, parent: this.top, previous: this.byName.get(name), value };
    this.top = run;
    this.byName.set(name, run);
  }

  close(name: string, onClose?: OnClose<T>): boolean {
    const match = this.byName.get(name);
    if (!match) return false;

    while (this.top !== match) this.pop(onClose, false);
    match.depth -= 1;
    if (match.depth === 0) this.pop(onClose, true);
    return true;
  }

  finish(onClose: OnClose<T>): void {
    while (this.top) this.pop(onClose, false);
  }

  private pop(onClose: OnClose<T> | undefined, matched: boolean): void {
    const run = this.top!;
    this.top = run.parent;
    if (run.previous) this.byName.set(run.name, run.previous);
    else this.byName.delete(run.name);
    if (run.value !== undefined) onClose?.(run.value, matched);
  }
}
