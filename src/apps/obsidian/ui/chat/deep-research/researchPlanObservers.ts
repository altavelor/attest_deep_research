const observationAttribute = "data-attest-plan-observer";
const observers = new WeakMap<HTMLElement, ResizeObserver>();
const transcriptSelector = ".attest-chat__transcript";
const mapGutterClass = "attest-chat__transcript--plan-map";

/** Reserves scrollbar space before the map measures the plan card's width. */
export function reservePlanMapScrollbarGutter(mapEl: HTMLElement): void {
  mapEl.closest(transcriptSelector)?.classList.add(mapGutterClass);
}

/** Observes plan elements for as long as their owning region stays rendered. */
export function observePlanResize(
  owner: HTMLElement,
  targets: readonly HTMLElement[],
  onResize: ResizeObserverCallback,
  options?: ResizeObserverOptions,
): void {
  const ResizeObserver = owner.ownerDocument.defaultView?.ResizeObserver;
  if (!ResizeObserver) return;
  const observer = new ResizeObserver(onResize);
  for (const target of targets) observer.observe(target, options);
  owner.setAttribute(observationAttribute, "");
  observers.set(owner, observer);
}

/** Disconnects plan observers and releases the gutter when the last map is removed. */
export function disposePlanObservers(containerEl: HTMLElement): void {
  for (const owner of containerEl.querySelectorAll<HTMLElement>(`[${observationAttribute}]`)) {
    observers.get(owner)?.disconnect();
    observers.delete(owner);
    owner.removeAttribute(observationAttribute);
  }
  const transcript = containerEl.closest(transcriptSelector);
  if (!transcript?.classList.contains(mapGutterClass)) return;
  const remainingMap = [...transcript.querySelectorAll(".attest-research-plan-map")].some(
    (map) => !containerEl.contains(map),
  );
  if (!remainingMap) transcript.classList.remove(mapGutterClass);
}
