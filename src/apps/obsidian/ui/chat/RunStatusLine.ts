import type { MetricLevel } from "@core/chat/runMetricsMath";
import type { RunState } from "@core/chat/runStatus";
import {
  createSvgIcon,
  createWaveLabel,
  createWorkflowIcon,
  phaseDelay,
  RING_PERIOD_MS,
  type WorkflowIconKey,
} from "./workflow/index";

export interface RunStatusView {
  state: RunState;
  texts: { label: string; detail: string };
  context: { percent: number; level: MetricLevel; title: string; ariaLabel?: string } | null;
}

export interface RunStatusLine {
  el: HTMLElement;
  metricsEl: HTMLElement;
  update(view: RunStatusView): void;
  setNotice(message: string | null): void;
  setAsked(asked: boolean): void;
}

const STATE_ICONS: Partial<Record<RunState["kind"], WorkflowIconKey>> = {
  running: "ring",
  waiting: "ring",
  toolFailed: "failed",
  failed: "failed",
  stopped: "stopped",
  done: "check",
};

export function createRunStatusLine(parent: HTMLElement): RunStatusLine {
  const el = parent.createDiv({ cls: "attest-chat__status-row" });
  const stateEl = el.createDiv({
    cls: "attest-chat__status-state",
    attr: { role: "status", "aria-live": "polite" },
  });
  const metricsEl = el.createDiv({
    cls: "attest-chat__status-metrics",
    attr: { role: "group" },
  });
  const contextEl = metricsEl.createSpan({
    cls: "attest-chat__status-context",
    attr: { role: "img" },
  });
  contextEl.hidden = true;
  const donut = createSvgIcon(
    contextEl,
    [{ circle: [8, 8, 6] }, { circle: [8, 8, 6] }],
    "attest-chat__status-context-donut",
  );
  const fill = donut.lastElementChild!;
  fill.setAttribute("pathLength", "100");
  const percentEl = contextEl.createSpan();

  let stateKey = "";
  let notice: HTMLElement | undefined;
  let kind: RunState["kind"] = "idle";
  let displayedTexts = { label: "", detail: "" };
  let detail: DetailNode | null = null;
  let asked = false;
  const syncHidden = (): void => {
    el.hidden = !asked && notice === undefined;
  };
  syncHidden();

  return {
    el,
    metricsEl,
    update({ state, texts, context }) {
      const key = JSON.stringify([state.kind, texts.label, el.lang]);
      const detailChanged = texts.detail !== displayedTexts.detail;
      if (stateKey !== key || (detailChanged && notice)) {
        stateKey = key;
        kind = state.kind;
        displayedTexts = texts;
        notice = undefined;
        detail = renderState(stateEl, kind, texts, el.lang);
      } else if (detailChanged) {
        displayedTexts = texts;
        detail = syncDetail(stateEl, kind, detail, texts.detail);
      }

      contextEl.hidden = context === null;
      if (context) {
        contextEl.toggleClass("is-warn", context.level === "warn");
        contextEl.toggleClass("is-crit", context.level === "crit");
        contextEl.setAttr("title", context.title);
        contextEl.setAttr("aria-label", context.ariaLabel ?? context.title);
        fill.setAttribute("stroke-dasharray", `${context.percent} 100`);
        percentEl.setText(
          new Intl.NumberFormat(el.lang || undefined, { style: "percent" }).format(
            context.percent / 100,
          ),
        );
      }
    },
    setNotice(message) {
      if (kind === "running" || kind === "waiting" || kind === "toolFailed") return;
      if (message) {
        stateEl.empty();
        notice = stateEl.createSpan({ cls: "attest-chat__status-notice", text: message });
      } else if (notice) {
        notice = undefined;
        detail = renderState(stateEl, kind, displayedTexts, el.lang);
      }
      syncHidden();
    },
    setAsked(value) {
      asked = value;
      syncHidden();
    },
  };
}

interface DetailNode {
  el: HTMLElement;
  text: Text;
}

function renderState(
  parent: HTMLElement,
  kind: RunState["kind"],
  texts: RunStatusView["texts"],
  locale: string,
): DetailNode | null {
  parent.empty();
  parent.dataset.kind = kind;
  const iconKey = STATE_ICONS[kind];
  if (!iconKey) return null;
  const rotating = kind === "running";
  const icon = createWorkflowIcon(
    parent,
    iconKey,
    rotating ? "attest-chat__workflow-icon--ring" : undefined,
  );
  if (rotating) icon.style.animationDelay = phaseDelay(RING_PERIOD_MS);

  const labelClass = "attest-chat__status-label";
  if (rotating) {
    createWaveLabel(parent, texts.label, labelClass, locale);
  } else {
    parent.createSpan({ cls: labelClass, text: texts.label, attr: { dir: "auto" } });
  }
  return texts.detail ? createDetail(parent, texts.detail) : null;
}

function createDetail(parent: HTMLElement, text: string): DetailNode {
  const el = parent.createSpan({
    cls: "attest-chat__status-detail",
    attr: { "aria-hidden": "true" },
  });
  const node = parent.ownerDocument.createTextNode(text);
  el.appendChild(node);
  return { el, text: node };
}

function syncDetail(
  parent: HTMLElement,
  kind: RunState["kind"],
  current: DetailNode | null,
  text: string,
): DetailNode | null {
  if (!STATE_ICONS[kind]) return current;
  if (!text) {
    current?.el.remove();
    return null;
  }
  if (!current) return createDetail(parent, text);
  current.text.data = text;
  return current;
}
