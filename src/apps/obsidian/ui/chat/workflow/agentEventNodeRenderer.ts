import type { ParentTimelineEvent } from "@core/chat/subAgentPlacement";
import {
  renderSubAgentEventContent,
  subAgentEventIcon,
  subAgentEventKind,
  subAgentEventOptions,
} from "../subAgentEvents";
import { enterNode } from "./nodeMotion";
import type { TimelineScope } from "./timelineResources";
import type { WorkflowIconKey } from "./workflowIcons";
import { workflowMarker } from "./workflowMarker";

const AGENT_EVENT_ICON_KEYS = new Map<string, WorkflowIconKey>([
  ["bot", "robot"],
  ["check", "check"],
  ["alert-triangle", "alert"],
  ["x", "failed"],
  ["layers", "layers"],
]);

export function agentEventIconKey(event: ParentTimelineEvent): WorkflowIconKey {
  return AGENT_EVENT_ICON_KEYS.get(subAgentEventIcon(event)) ?? "dot";
}

/** Renders one sub-agent dispatch or notice as a timeline node whose icon sits on the rail. */
export function renderAgentEventNode(
  listEl: HTMLElement,
  event: ParentTimelineEvent,
  scope: TimelineScope,
): void {
  const kind = subAgentEventKind(event);
  const key = event.kind === "agent-dispatch" ? event.dispatch.eventKey : event.notice.eventKey;
  const node = listEl.createDiv({
    cls: `attest-chat__workflow-node attest-chat__workflow-node--agent attest-chat__workflow-agent--${kind}`,
    attr: { "data-event-key": key },
  });
  enterNode(node, scope.motion.entrance(`event:${key}`));
  const marker = workflowMarker(node, agentEventIconKey(event), "agent");
  marker.dataset.icon = subAgentEventIcon(event);
  const body = node.createDiv({ cls: "attest-chat__workflow-body attest-chat__workflow-agent" });
  const { t, onOpenSubAgentSession } = scope.context;
  renderSubAgentEventContent(body, event, subAgentEventOptions(t, onOpenSubAgentSession));
}
