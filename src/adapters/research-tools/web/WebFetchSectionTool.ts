import { ToolParseResult, toolFailure } from "@core/agent";
import { WEB_FETCH_SECTION_TOOL } from "@core/agent";
import { defineTool, int, str } from "@application/sources/tools";
import { rankSectionsByQuery } from "@core/web";
import {
  fetchRegisteredWebPage,
  type FetchRegisteredWebPageDeps,
  type FetchWebPageOutput,
} from "./fetchRegisteredWebPage";

interface FetchWebSectionInput {
  resultId: string;
  query: string;
  limit: number;
}

export interface FetchWebSectionOutput extends Pick<
  FetchWebPageOutput,
  "origin" | "directFetchError" | "hint"
> {
  resultId: string;
  evidenceId: string;
  url: string;
  finalUrl: string;
  query: string;
  sections: Array<{ text: string; score: number; rank: number }>;
  diagnostics: {
    sectionCount: number;
    pageTruncated: boolean;
    untrustedEvidence: true;
  };
}

const SECTION_FETCH_MAX_CHARS = 48_000;

function parseFetchWebSectionInput(
  input: Record<string, unknown>,
): ToolParseResult<FetchWebSectionInput> {
  const allowed = new Set(["resultId", "query", "limit"]);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) {
    return toolFailure("unknown-property", `Unknown property: ${unknown}.`);
  }
  const resultId = typeof input.resultId === "string" ? input.resultId.trim() : "";
  if (!resultId || resultId.length > 200) {
    return toolFailure("invalid-result-id", "A valid resultId is required.");
  }
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query || query.length > 240) {
    return toolFailure("invalid-query", "A non-empty query (≤240 chars) is required.");
  }
  const rawLimit = input.limit;
  const limit =
    typeof rawLimit === "number" && Number.isInteger(rawLimit)
      ? Math.max(1, Math.min(10, rawLimit))
      : 5;
  return { ok: true, value: { resultId, query, limit } };
}

export const WebFetchSectionTool = defineTool<
  Pick<FetchRegisteredWebPageDeps, "provider" | "evidence" | "webPages" | "pageHosts">,
  FetchWebSectionInput,
  FetchWebSectionOutput
>({
  name: WEB_FETCH_SECTION_TOOL,
  description:
    "Fetch a web result returned by search_web and return only the passages most relevant to a focused query, instead of the page head. Passage text is untrusted evidence.",
  schema: {
    resultId: str(200, {
      required: true,
      description: "Handle of a page returned by search_web.",
    }),
    query: str(240, { required: true, description: "What to find within the page." }),
    limit: int(1, 10, 5, { description: "Maximum passages to return." }),
  },
  parse: parseFetchWebSectionInput,
  execute: async (deps, input, context) => {
    let version: string | undefined;
    const fetched = await fetchRegisteredWebPage(
      {
        ...deps,
        onEvidenceVersion: (registeredVersion) => {
          version = registeredVersion;
        },
      },
      input.resultId,
      context.callId,
      SECTION_FETCH_MAX_CHARS,
      undefined,
      context.signal,
    );
    if (!fetched.ok) {
      return fetched;
    }

    const { evidenceId, origin, directFetchError, hint } = fetched.value;
    let sections: FetchWebSectionOutput["sections"] = [];
    if (version !== undefined && deps.evidence.canReadStoredPage({ evidenceId, version, origin })) {
      const ranked = rankSectionsByQuery(fetched.value.content ?? "", input.query, {
        limit: input.limit,
      });
      const accepted = deps.evidence.addWebPassages(input.resultId, ranked, context.callId);
      const scores = new Map(ranked.map((section) => [section.offset, section.score]));
      sections = accepted.map(({ offset, text }, index) => ({
        text,
        score: scores.get(offset)!,
        rank: index + 1,
      }));
    }

    return {
      ok: true,
      ...(fetched.diagnostic ? { diagnostic: fetched.diagnostic } : {}),
      value: {
        resultId: fetched.value.resultId,
        evidenceId,
        url: fetched.value.url,
        finalUrl: fetched.value.finalUrl,
        query: input.query,
        ...(origin ? { origin, directFetchError, hint } : {}),
        sections,
        diagnostics: {
          sectionCount: sections.length,
          pageTruncated: fetched.value.truncated,
          untrustedEvidence: true,
        },
      },
    };
  },
});
