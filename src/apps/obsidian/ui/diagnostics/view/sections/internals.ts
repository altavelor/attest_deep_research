import { DiagnosticReportV3 } from "../../report/types";
import {
  BadgeVariant,
  badge,
  bulletList,
  callout,
  code,
  collapsedCard,
  dataTable,
  dl,
  joined,
  sub,
  tag,
  yesNo,
} from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportNode, el } from "../tree";
import { subAgentNodes } from "./subAgents";

type Reasoning = DiagnosticReportV3["reasoning"];
type Answer = DiagnosticReportV3["answer"];

/** Draws the collapsed internals card, or null when the run recorded no stream, attempt or answer internals. */
export function internalsNode(report: DiagnosticReportV3): ReportNode | null {
  const { reasoning, answer } = report;
  return collapsedCard(
    "Internals",
    [
      ...streamNodes(reasoning),
      ...subAgentNodes(reasoning.thinkingLoop),
      ...attemptNodes(reasoning),
      ...projectionNodes(answer),
      ...deliveryNodes(answer),
      ...citationNodes(answer),
      ...citationWarningNodes(answer),
    ],
    { id: SECTION_IDS.internals },
  );
}

function streamNodes(reasoning: Reasoning): ReportNode[] {
  const stream = reasoning.stream;
  if (!stream) return [];
  const terminal: BadgeVariant = stream.terminalEventObserved ? "success" : "warning";
  const rows: Array<[string, ReportNode | string]> = [
    ["Protocol", `${stream.protocol} (${stream.protocolSource})`],
    [
      "Dialects",
      stream.observedDialects.length > 0
        ? el("span", undefined, ...stream.observedDialects.map(tag))
        : badge("none", "neutral"),
    ],
    ["Frames / malformed", `${stream.frameCount} / ${stream.malformedFrameCount}`],
    [
      "Reasoning Δ / Text Δ / Tool Δ",
      `${stream.reasoningDeltaCount} / ${stream.textDeltaCount} / ${stream.toolDeltaCount}`,
    ],
    ["Terminal event", badge(String(stream.terminalEventObserved), terminal)],
  ];
  if (stream.firstByteMs !== undefined) rows.push(["First byte", `${stream.firstByteMs} ms`]);
  const nodes = [sub("Stream"), dl(rows)];
  if (stream.warnings.length > 0) nodes.push(callout("warning", bulletList(stream.warnings)));
  return nodes;
}

function attemptNodes(reasoning: Reasoning): ReportNode[] {
  if (reasoning.attempts.length === 0) return [];
  return [
    sub("Attempts"),
    dataTable(
      ["#", "Protocol", "Status", "Output", "Error"],
      reasoning.attempts.map((attempt) => [
        String(attempt.attempt),
        attempt.protocol,
        attempt.status,
        yesNo(attempt.outputEmitted),
        attempt.errorCode ?? "—",
      ]),
    ),
  ];
}

function projectionNodes(answer: Answer): ReportNode[] {
  const projection = answer.projection;
  if (!projection) return [];
  return [
    sub("Projection"),
    dl([
      ["Reasoning segments", String(projection.reasoningSegments)],
      [
        "Checkpoints / final commits",
        `${projection.checkpointsCreated} / ${projection.finalAnswersCommitted}`,
      ],
      ["Buffered text chars", String(projection.bufferedTextChars)],
    ]),
  ];
}

function deliveryNodes(answer: Answer): ReportNode[] {
  const delivery = answer.delivery;
  if (!delivery) return [];
  const persistence: BadgeVariant =
    delivery.persistenceStatus === "saved"
      ? "success"
      : delivery.persistenceStatus === "failed"
        ? "danger"
        : "neutral";
  return [
    sub("Delivery"),
    dl([
      [
        "Events / UI patches / renders",
        `${delivery.projectorEventsReceived} / ${delivery.uiPatchesApplied} / ${delivery.markdownRenders}`,
      ],
      ["Coalesced updates", String(delivery.coalescedUpdates)],
      ["Persistence", badge(delivery.persistenceStatus, persistence)],
    ]),
  ];
}

function citationNodes(answer: Answer): ReportNode[] {
  const stats = answer.stats;
  if (!stats) return [];
  const citations = stats.citations;
  const distribution = Object.entries(citations.byLabel)
    .map(([id, count]) => `${id}: ${count}`)
    .join(", ");
  return [
    sub("Answer and citations"),
    dl([
      [
        "Characters / words / sentences",
        `${stats.characters} / ${stats.words} / ${stats.sentences}`,
      ],
      [
        "Citation occurrences / unique labels",
        `${citations.occurrences} / ${citations.uniqueLabels}`,
      ],
      ["Citations per 100 words", String(citations.per100Words)],
      ["Sentences with citations", `${citations.sentenceCoverage}%`],
      ["Maximum labels per sentence", String(citations.maxLabelsPerSentence)],
      ["Collapsed citation occurrences", String(citations.collapsedOccurrences)],
      [
        "Citation verification",
        citations.verificationRan ? badge("ran", "success") : badge("not run", "warning"),
      ],
      ["Citation distribution", distribution || "—"],
      ["Prompt sources not cited", citations.uncitedPromptSourceIds.join(", ") || "—"],
    ]),
  ];
}

function citationWarningNodes(answer: Answer): ReportNode[] {
  const nodes: ReportNode[] = [];
  if (answer.unknownCitationIds.length > 0) {
    nodes.push(
      callout(
        "danger",
        el("strong", undefined, "Unknown citation IDs:"),
        " ",
        joined(
          answer.unknownCitationIds.map((id) => code(id)),
          " ",
        ),
      ),
    );
  }
  if (answer.unverifiedCitations.length > 0) {
    nodes.push(
      callout(
        "warning",
        el("strong", undefined, "Unverified citations (claim ≁ source text):"),
        " ",
        joined(
          answer.unverifiedCitations.map((id) => code(id)),
          " ",
        ),
      ),
    );
  }
  return nodes;
}
