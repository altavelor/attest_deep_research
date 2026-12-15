import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";
import { addWebSourceSelection, type WebSourceTally } from "@core/research";
import { redactSensitiveText } from "@shared";

/** Collects one run's web source outcomes and forwards the original selection to its listener. */
export function trackWebSourceSelections(
  listener: ((selection: WebSourceSelectionDiagnostics) => void) | undefined,
) {
  let tallies: readonly WebSourceTally[] = [];
  return {
    onSelection: (selection: WebSourceSelectionDiagnostics): void => {
      tallies = addWebSourceSelection(tallies, {
        ...selection,
        sources: selection.sources.map((source) =>
          source.reason ? { ...source, reason: redactSensitiveText(source.reason) } : source,
        ),
      });
      listener?.(selection);
    },
    telemetry(): { webSources?: readonly WebSourceTally[] } {
      return tallies.length > 0 ? { webSources: tallies } : {};
    },
  };
}
