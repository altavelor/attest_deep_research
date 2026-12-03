const observationAttribute = "data-attest-plan-observer";
const observers = new WeakMap<HTMLElement, ResizeObserver>();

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

/** Disconnects plan observers before replacing or closing their container. */
export function disposePlanObservers(containerEl: HTMLElement): void {
  for (const owner of containerEl.querySelectorAll<HTMLElement>(`[${observationAttribute}]`)) {
    observers.get(owner)?.disconnect();
    observers.delete(owner);
    owner.removeAttribute(observationAttribute);
  }
}
