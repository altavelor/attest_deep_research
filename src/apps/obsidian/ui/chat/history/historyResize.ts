import { setIcon } from "obsidian";

export interface HistorySize {
  width: number;
  height: number;
}

/** Binds pointer and keyboard resizing to the popover's own grip. */
export function bindHistoryResize(
  popover: HTMLElement,
  label: string,
  resize: (size: HistorySize | null) => void,
): void {
  const grip = popover.ownerDocument.createElement("button");
  grip.type = "button";
  grip.className = "attest-chat__history-resize";
  grip.setAttribute("aria-label", label);
  grip.title = label;
  setIcon(grip, "grip");
  popover.append(grip);

  const mobile = () => popover.ownerDocument.defaultView?.matchMedia("(max-width: 600px)").matches;
  const size = () => ({ width: popover.offsetWidth, height: popover.offsetHeight });
  let drag: { pointerId: number; x: number; y: number; start: HistorySize } | undefined;

  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, start: size() };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener("pointermove", (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    resize({
      width: drag.start.width + drag.x - event.clientX,
      height: drag.start.height + (event.clientY - drag.y) * (mobile() ? -1 : 1),
    });
  });
  grip.addEventListener("lostpointercapture", () => {
    drag = undefined;
  });
  grip.addEventListener("keydown", (event) => {
    const next = size();
    const step = event.shiftKey ? 48 : 16;
    switch (event.key) {
      case "ArrowLeft":
        next.width += step;
        break;
      case "ArrowRight":
        next.width -= step;
        break;
      case "ArrowUp":
        next.height += mobile() ? step : -step;
        break;
      case "ArrowDown":
        next.height += mobile() ? -step : step;
        break;
      case "Home":
        event.preventDefault();
        resize(null);
        return;
      default:
        return;
    }
    event.preventDefault();
    resize(next);
  });
}

export function applyHistorySize(popover: HTMLElement, size: HistorySize | null): void {
  popover.classList.toggle("is-resized", size !== null);
  if (size) {
    popover.style.setProperty("--attest-history-width", `${Math.max(240, size.width)}px`);
    popover.style.setProperty("--attest-history-height", `${Math.max(192, size.height)}px`);
  } else {
    popover.style.removeProperty("--attest-history-width");
    popover.style.removeProperty("--attest-history-height");
  }
}
