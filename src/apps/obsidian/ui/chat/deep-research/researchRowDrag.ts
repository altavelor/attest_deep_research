export const ROW_DRAG_HANDLE_CLASS = "attest-research-editor__drag-handle";

const ITEM = "attest-research-editor__item";
const STAGE = ".attest-research-editor__stage";
const LIFTED = `${ITEM}--dragging`;
const INSERT_BEFORE = `${ITEM}--insert-before`;
const INSERT_AFTER = `${ITEM}--insert-after`;
const DRAG_THRESHOLD = 4;
const SCROLL_EDGE = 44;
const MAX_SCROLL_STEP = 14;

interface DropTarget {
  readonly row: Element;
  readonly marker: string;
  readonly position: number;
}

/** Binds pointer reordering to the editor's handles and owns each gesture's lifetime. */
export function bindResearchRowDrag(
  editor: HTMLElement,
  move: (branchId: string, position: number, handle: HTMLButtonElement) => void,
) {
  let cancel: (() => void) | undefined;
  const start = (event: PointerEvent): void => {
    if (cancel || !event.isPrimary || event.button !== 0) return;
    const target = event.target as Element | null;
    const handle = target?.closest?.<HTMLButtonElement>(`.${ROW_DRAG_HANDLE_CLASS}`);
    const row = handle?.closest<HTMLElement>(`.${ITEM}`);
    const list = row?.parentElement;
    const stage = list?.closest(STAGE);
    const doc = editor.ownerDocument;
    const win = doc.defaultView;
    if (!handle || !row || !list || !stage || !win || list.childElementCount < 2) return;

    const { pointerId, clientX: startX, clientY: startY } = event;
    handle.setPointerCapture(pointerId);
    const transcript = editor.closest<HTMLElement>(".attest-chat__transcript");
    const footer = editor.querySelector<HTMLElement>(".attest-research-editor__footer");
    let dragging = false;
    let indicator: DropTarget | undefined;
    let scrollFrame: number | undefined;
    const clearIndicator = (): void => {
      indicator?.row.classList.remove(indicator.marker);
      indicator = undefined;
    };
    const hitAt = (event: PointerEvent): Element | null =>
      doc.elementFromPoint(event.clientX, event.clientY);
    const cancelIfOutside = (event: PointerEvent): Element | null => {
      const hit = hitAt(event);
      if (editor.contains(hit)) return hit;
      cleanup();
      return null;
    };
    const getDropTarget = (hit: Element | null, y: number): DropTarget | undefined =>
      stage.contains(hit) ? insertionTarget(list, row, y) : undefined;
    const stopScrolling = (): void => {
      if (scrollFrame !== undefined) win.cancelAnimationFrame(scrollFrame);
      scrollFrame = undefined;
    };
    const track = (event: PointerEvent, hit = cancelIfOutside(event)): void => {
      if (!hit) return;
      const drop = getDropTarget(hit, event.clientY);
      if (indicator?.row !== drop?.row || indicator?.marker !== drop?.marker) {
        clearIndicator();
        indicator = drop;
        indicator?.row.classList.add(indicator.marker);
      }
      if (!drop || !transcript) return;
      const nextScrollTop = () => edgeScrollTop(transcript, footer, win.innerHeight, event.clientY);
      if (nextScrollTop() === transcript.scrollTop) return;
      scrollFrame = win.requestAnimationFrame(() => {
        scrollFrame = undefined;
        const hit = cancelIfOutside(event);
        if (!hit) return;
        if (!stage.contains(hit)) {
          clearIndicator();
          return;
        }
        const previous = transcript.scrollTop;
        transcript.scrollTop = nextScrollTop();
        if (transcript.scrollTop !== previous) track(event);
      });
    };
    const update = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const hit = cancelIfOutside(event);
      if (!hit) return;
      if (!dragging) {
        if (Math.hypot(event.clientX - startX, event.clientY - startY) < DRAG_THRESHOLD) return;
        dragging = true;
        row.classList.add(LIFTED);
      }
      event.preventDefault();
      stopScrolling();
      track(event, hit);
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const drop = dragging ? getDropTarget(hitAt(event), event.clientY) : undefined;
      cleanup();
      if (drop) move(row.dataset.branchId!, drop.position, handle);
    };
    const cancelPointer = (event: PointerEvent): void => {
      if (event.pointerId === pointerId) cleanup();
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    };
    const cleanup = (): void => {
      doc.removeEventListener("pointermove", update, true);
      doc.removeEventListener("pointerup", finish, true);
      doc.removeEventListener("pointercancel", cancelPointer, true);
      handle.removeEventListener("lostpointercapture", cancelPointer);
      win.removeEventListener("keydown", escape, true);
      win.removeEventListener("blur", cleanup);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      stopScrolling();
      clearIndicator();
      row.classList.remove(LIFTED);
      cancel = undefined;
    };

    cancel = cleanup;
    doc.addEventListener("pointermove", update, true);
    doc.addEventListener("pointerup", finish, true);
    doc.addEventListener("pointercancel", cancelPointer, true);
    handle.addEventListener("lostpointercapture", cancelPointer);
    win.addEventListener("keydown", escape, true);
    win.addEventListener("blur", cleanup);
  };

  editor.addEventListener("pointerdown", start);
  return {
    cancel: () => cancel?.(),
    dispose(): void {
      cancel?.();
      editor.removeEventListener("pointerdown", start);
    },
  };
}

function insertionTarget(
  list: HTMLElement,
  dragged: HTMLElement,
  y: number,
): DropTarget | undefined {
  const peers = [...list.children].filter((row) => row !== dragged);
  const next = peers.findIndex((row) => {
    const { top, height } = row.getBoundingClientRect();
    return y < top + height / 2;
  });
  if (next >= 0) return { row: peers[next]!, marker: INSERT_BEFORE, position: next };
  const last = peers.at(-1);
  return last ? { row: last, marker: INSERT_AFTER, position: peers.length } : undefined;
}

function edgeScrollTop(
  transcript: HTMLElement,
  footer: HTMLElement | null,
  viewportHeight: number,
  y: number,
): number {
  const rect = transcript.getBoundingClientRect();
  const top = Math.max(0, rect.top);
  const bottom = Math.min(
    viewportHeight,
    rect.bottom,
    footer?.getBoundingClientRect().top ?? Infinity,
  );
  const edge = Math.min(SCROLL_EDGE, (bottom - top) / 2);
  const current = transcript.scrollTop;
  if (edge <= 0 || y < top || y >= bottom) return current;
  const up = Math.max(0, 1 - (y - top) / edge);
  const down = Math.max(0, 1 - (bottom - y) / edge);
  const step = Math.round((down - up) * MAX_SCROLL_STEP);
  return Math.max(0, Math.min(transcript.scrollHeight - transcript.clientHeight, current + step));
}
