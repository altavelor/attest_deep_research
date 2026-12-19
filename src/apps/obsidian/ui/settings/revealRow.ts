const REVEAL_DURATION_MS = 1600;
const FOCUS_TARGET = 'button:not(:disabled), [role="button"]:not([aria-disabled="true"])';
const pendingReveals = new WeakMap<HTMLElement, number>();

/** Opens every collapsed group that contains the row by pressing the toggle that controls it. */
function expandCollapsedAncestors(containerEl: HTMLElement, row: HTMLElement): void {
  const toggles = Array.from(containerEl.querySelectorAll<HTMLElement>("[aria-controls]"));
  for (
    let hidden = row.closest<HTMLElement>("[hidden]");
    hidden;
    hidden = hidden.parentElement?.closest<HTMLElement>("[hidden]") ?? null
  ) {
    const id = hidden.id;
    toggles.find((toggle) => id !== "" && toggle.getAttribute("aria-controls") === id)?.click();
  }
}

/**
 * Scrolls the settings row with the given id into view, focuses its first control and marks it with
 * a short outline pulse. Returns false when no such row is rendered; the timer that clears the mark
 * is handed to the caller so it can be cancelled when the tab is hidden.
 */
export function revealRow(
  containerEl: HTMLElement,
  rowId: string,
  registerTimeout: (id: number) => number,
): boolean {
  const rows = containerEl.querySelectorAll<HTMLElement>("[data-attest-row]");
  const row = Array.from(rows).find((candidate) => candidate.dataset.attestRow === rowId);
  if (!row) return false;

  expandCollapsedAncestors(containerEl, row);
  row.scrollIntoView({ block: "center" });
  row.querySelector<HTMLElement>(FOCUS_TARGET)?.focus({ preventScroll: true });

  const previous = pendingReveals.get(row);
  if (previous !== undefined) window.clearTimeout(previous);
  row.removeClass("is-revealed");
  void row.offsetWidth;
  row.addClass("is-revealed");
  pendingReveals.set(
    row,
    registerTimeout(
      window.setTimeout(() => {
        row.removeClass("is-revealed");
        pendingReveals.delete(row);
      }, REVEAL_DURATION_MS),
    ),
  );
  return true;
}
