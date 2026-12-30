import { expect, it } from "vitest";
import { createTranslator } from "@adapters/i18n";
import type { EmbeddingModelProfile } from "@adapters/settings";
import { embeddingRowStatus } from "@apps/obsidian/ui/settings/rowStatus";

const t = createTranslator("en").t;

it("shows the server and embedding model when available and the suspension reason when suspended", () => {
  const profile: EmbeddingModelProfile = {
    id: "embedding",
    name: "Embeddings",
    serverProfileId: "server",
    modelName: "embedding-model",
    createdAt: "now",
    updatedAt: "now",
  };
  const input = { profile, serverName: "Local server" };

  expect(embeddingRowStatus(t, input)).toEqual({
    kind: "ok",
    text: "Local server · embedding-model",
  });
  expect(embeddingRowStatus(t, { ...input, serverName: undefined })).toEqual({
    kind: "ok",
    text: "embedding-model",
  });
  expect(embeddingRowStatus(t, { ...input, profile: { ...profile, isSuspended: true } })).toEqual({
    kind: "warn",
    text: "Suspended",
  });
});
