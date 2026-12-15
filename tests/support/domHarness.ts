import { vi } from "vitest";

export interface ElementInit {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
  type?: string;
  href?: string;
  value?: string;
  placeholder?: string;
  title?: string;
}

type AttrValue = string | number | boolean | null;

type Callback = (el: HTMLElement) => void;

type Creator = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  init?: ElementInit,
  callback?: (el: HTMLElementTagNameMap[K]) => void,
) => HTMLElementTagNameMap[K];

function applyInit(el: HTMLElement, init: ElementInit): void {
  if (init.cls) {
    const classes = Array.isArray(init.cls) ? init.cls : init.cls.split(/\s+/);
    el.classList.add(...classes.filter((name) => name.length > 0));
  }
  if (init.text !== undefined) el.textContent = init.text;
  for (const key of ["type", "href", "value", "placeholder", "title"] as const) {
    const value = init[key];
    if (value !== undefined) el.setAttribute(key, value);
  }
  for (const [name, value] of Object.entries(init.attr ?? {})) {
    if (value === null || value === false) continue;
    el.setAttribute(name, value === true ? "" : String(value));
  }
}

/**
 * Installs the Obsidian DOM helper methods on the happy-dom prototypes so UI
 * modules can be executed as-is in tests. Obsidian adds these to Element at
 * runtime; without them every renderer throws on its first createDiv call.
 */
export function installObsidianDomHelpers(): void {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const globals = globalThis as unknown as Record<string, unknown>;
  const detached = (tag: string, init?: ElementInit, callback?: Callback) => {
    const el = document.createElement(tag);
    applyInit(el, init ?? {});
    callback?.(el);
    return el;
  };
  globals.createEl = detached;
  globals.createDiv = (init?: ElementInit, callback?: Callback) => detached("div", init, callback);
  globals.createSpan = (init?: ElementInit, callback?: Callback) =>
    detached("span", init, callback);
  globals.createFragment = () => document.createDocumentFragment();
  Object.defineProperty(globalThis, "activeDocument", { configurable: true, get: () => document });
  Object.defineProperty(globalThis, "activeWindow", { configurable: true, get: () => window });
  if (typeof proto.createEl === "function") return;

  Object.defineProperty(Node.prototype, "win", {
    configurable: true,
    get(this: Node) {
      const ownerDocument = this.ownerDocument ?? document;
      const ownerWindow = ownerDocument.defaultView ?? window;
      return Object.assign(Object.create(ownerWindow), {
        createFragment: () => ownerDocument.createDocumentFragment(),
      });
    },
  });

  const createEl: Creator = function createEl(this: Element, tag, init = {}, callback) {
    const el = this.ownerDocument.createElement(tag);
    applyInit(el, init);
    this.appendChild(el);
    callback?.(el);
    return el;
  };

  proto.createEl = createEl;

  proto.createDiv = function createDiv(this: Element, init?: ElementInit, callback?: Callback) {
    return createEl.call(this, "div", init, callback);
  };

  proto.createSpan = function createSpan(this: Element, init?: ElementInit, callback?: Callback) {
    return createEl.call(this, "span", init, callback);
  };

  proto.empty = function empty(this: Element) {
    while (this.firstChild) this.removeChild(this.firstChild);
  };

  proto.detach = function detach(this: Element) {
    this.remove();
  };

  proto.addClass = function addClass(this: Element, ...classes: string[]) {
    this.classList.add(...classes);
  };

  proto.removeClass = function removeClass(this: Element, ...classes: string[]) {
    this.classList.remove(...classes);
  };

  proto.toggleClass = function toggleClass(
    this: Element,
    classes: string | string[],
    value: boolean,
  ) {
    for (const name of Array.isArray(classes) ? classes : [classes]) {
      this.classList.toggle(name, value);
    }
  };

  proto.hasClass = function hasClass(this: Element, name: string) {
    return this.classList.contains(name);
  };

  proto.appendText = function appendText(this: Element, text: string) {
    this.appendChild(this.ownerDocument.createTextNode(text));
  };

  proto.setText = function setText(this: Element, text: string) {
    this.textContent = text;
  };

  proto.setAttr = function setAttr(this: Element, name: string, value: AttrValue) {
    if (value === null || value === false) {
      this.removeAttribute(name);
      return;
    }
    this.setAttribute(name, value === true ? "" : String(value));
  };

  proto.setCssStyles = function setCssStyles(
    this: HTMLElement,
    styles: Partial<CSSStyleDeclaration>,
  ) {
    Object.assign(this.style, styles);
  };

  proto.setCssProps = function setCssProps(this: HTMLElement, props: Record<string, string>) {
    for (const [name, value] of Object.entries(props)) this.style.setProperty(name, value);
  };
}

/** Creates a detached-from-previous-test container attached to document.body. */
export function createContainer(): HTMLElement {
  installObsidianDomHelpers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  return container;
}

export function resetDom(): void {
  document.body.innerHTML = "";
}

const FAKED_TIMERS = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "performance",
] as const;

/**
 * Installs fake timers covering the window timers and animation frames UI code
 * uses, so timer-driven behaviour is advanced explicitly instead of waited on.
 */
export function useDomFakeTimers(): void {
  vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });
}

export function restoreDomTimers(): void {
  vi.useRealTimers();
}

/** Advances fake timers and drains the promises their callbacks resolve. */
export async function advanceTime(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

export function pendingTimerCount(): number {
  return vi.getTimerCount();
}

/** Observes only explicitly simulated resizes and records the targets released on disconnect. */
export function installResizeObserverMock() {
  const observers = new Set<ResizeObserverMock>();
  const disconnect = vi.fn<(targets: readonly Element[]) => void>();
  class ResizeObserverMock {
    private readonly targets = new Set<Element>();

    constructor(private readonly callback: ResizeObserverCallback) {}

    observe(target: Element): void {
      this.targets.add(target);
      observers.add(this);
    }

    unobserve(target: Element): void {
      this.targets.delete(target);
    }

    disconnect(): void {
      disconnect([...this.targets]);
      this.targets.clear();
      observers.delete(this);
    }

    resize(target: Element, width: number): void {
      if (this.targets.has(target)) {
        this.callback(
          [{ target, contentRect: new DOMRect(0, 0, width, 0) } as ResizeObserverEntry],
          this,
        );
      }
    }
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  return {
    resize: (target: Element, width = target.getBoundingClientRect().width): void => {
      for (const observer of observers) observer.resize(target, width);
    },
    disconnect,
  };
}
