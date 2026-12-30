export interface PageOutcome {
  ok: boolean;
  host?: string;
  resultId?: string;
}

export function parsePageOutcomes(resultJson: string | undefined): PageOutcome[] {
  return parsePageOutcomeSlots(resultJson).filter((page) => page !== undefined);
}

export function parsePageOutcomeSlots(resultJson: string | undefined): (PageOutcome | undefined)[] {
  if (!resultJson) return [];
  let payload: { pages?: unknown; value?: { pages?: unknown } } | null;
  try {
    payload = JSON.parse(resultJson) as typeof payload;
  } catch {
    return [];
  }

  const pages: unknown = Array.isArray(payload?.pages) ? payload.pages : payload?.value?.pages;
  if (!Array.isArray(pages)) return [];

  return (pages as unknown[]).map((page) => {
    if (typeof page !== "object" || !page || !("ok" in page) || typeof page.ok !== "boolean") {
      return undefined;
    }
    const host =
      hostname("finalUrl" in page ? page.finalUrl : undefined) ??
      hostname("url" in page ? page.url : undefined);
    return {
      ok: page.ok,
      ...(host ? { host } : {}),
      ...("resultId" in page && typeof page.resultId === "string"
        ? { resultId: page.resultId }
        : {}),
    };
  });
}

function hostname(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value).hostname || undefined;
  } catch {
    return undefined;
  }
}
