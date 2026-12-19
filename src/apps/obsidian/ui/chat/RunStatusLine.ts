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

  return {
    el,
    metricsEl,
    update({ state, texts, context }) {
      const key = JSON.stringify([state.kind, texts.label, texts.detail, el.lang]);
      if (stateKey !== key) {
        stateKey = key;
        kind = state.kind;
        displayedTexts = texts;
        notice = undefined;
        renderState(stateEl, kind, texts, el.lang);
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
        renderState(stateEl, kind, displayedTexts, el.lang);
      }
    },
  };
}

function renderState(
  parent: HTMLElement,
  kind: RunState["kind"],
  texts: RunStatusView["texts"],
  locale: string,
): void {
  parent.empty();
  parent.dataset.kind = kind;
  const iconKey = STATE_ICONS[kind];
  if (!iconKey) return;
  const rotating = kind === "running";
  const icon = createWorkflowIcon(
    parent,
    iconKey,
    rotating ? "attest-chat__workflow-icon--ring" : undefined,
  );
  if (rotating) icon.style.animationDelay = phaseDelay(RING_PERIOD_MS);

  const labelClass = "attest-chat__status-label";
  if (rotating && !locale.startsWith("ar")) {
    createWaveLabel(parent, texts.label, labelClass);
  } else {
    parent.createSpan({ cls: labelClass, text: texts.label, attr: { dir: "auto" } });
  }
  if (texts.detail) {
    parent.createSpan({ cls: "attest-chat__status-detail", text: texts.detail });
  }
}
