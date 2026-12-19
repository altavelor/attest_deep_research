import { expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { DEFAULT_SETTINGS, type AttestSettings } from "@adapters/settings";
import { findWebSourceDescriptor, WEB_SOURCE_CATALOG, type WebSourceProfile } from "@core/web";
import { webSourceRowStatus, webSourcesSummary } from "@apps/obsidian/ui/settings/webSourceStatus";

const t = createTranslator("en").t;
const brave = findWebSourceDescriptor("brave")!;
const configured: WebSourceProfile = {
  sourceId: "brave",
  activation: "auto",
  credentials: { apiKey: "k" },
};

it("marks a source without required credentials off and names the missing fields", () => {
  const status = webSourceRowStatus(t, {
    descriptor: brave,
    profile: { ...configured, credentials: {} },
    issue: undefined,
  });

  expect(status).toEqual({ kind: "off", text: `${brave.freeTierNote} · API key required` });
});

it("maps each issue reason to its dot kind and keeps a switched-off source off", () => {
  const until = 0;
  const kind = (reason: "unauthorized" | "rate-limited" | "payment-required") =>
    webSourceRowStatus(t, { descriptor: brave, profile: configured, issue: { reason, until } });

  expect(kind("unauthorized")).toEqual({
    kind: "error",
    text: "Credentials rejected — check the API key",
  });
  expect(kind("rate-limited").kind).toBe("warn");
  expect(kind("payment-required").kind).toBe("warn");
  expect(
    webSourceRowStatus(t, { descriptor: brave, profile: configured, issue: undefined }),
  ).toEqual({ kind: "ok", text: `${brave.freeTierNote} · configured` });
  expect(
    webSourceRowStatus(t, {
      descriptor: brave,
      profile: { ...configured, activation: "off" },
      issue: { reason: "unauthorized", until },
    }).kind,
  ).toBe("off");
});

it("summarises the enabled sources: none, the first six names then +N, and the worst issue", () => {
  const enable = (count: number): AttestSettings => ({
    ...DEFAULT_SETTINGS,
    webSources: WEB_SOURCE_CATALOG.slice(0, count).map((descriptor) => ({
      sourceId: descriptor.id,
      activation: "auto",
      credentials: {},
    })),
  });
  const total = WEB_SOURCE_CATALOG.length;
  const noIssue = () => undefined;

  expect(webSourcesSummary(t, { settings: enable(0), getIssue: noIssue })).toEqual({
    status: { kind: "off", text: "None enabled" },
    enabled: 0,
    total,
  });
  const six = webSourcesSummary(t, { settings: enable(6), getIssue: noIssue });
  expect(six.status.text).toBe(
    WEB_SOURCE_CATALOG.slice(0, 6)
      .map((d) => d.label)
      .join(", "),
  );
  const seven = webSourcesSummary(t, { settings: enable(7), getIssue: noIssue });
  expect(seven).toMatchObject({ enabled: 7, total, status: { kind: "ok" } });
  expect(seven.status.text).toBe(`${six.status.text} +1`);

  const warn = (id: string) =>
    id === WEB_SOURCE_CATALOG[1].id ? { reason: "rate-limited" as const, until: 0 } : undefined;
  const reject = (id: string) =>
    id === WEB_SOURCE_CATALOG[2].id ? { reason: "unauthorized" as const, until: 0 } : warn(id);
  expect(webSourcesSummary(t, { settings: enable(3), getIssue: warn }).status.kind).toBe("warn");
  expect(webSourcesSummary(t, { settings: enable(3), getIssue: reject }).status.kind).toBe("error");
});
