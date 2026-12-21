import { MAX_DESCRIPTION_CHARS, type ImageCandidate } from "@core/media";
import { isRecord } from "@shared";

const SOURCES = new Set(["alt", "caption", "attribute", "context"]);

/** Reads a stored image, keeping its description and position only when they have the right shape. */
export function readStoredImage(value: ImageCandidate): ImageCandidate {
  const { description, descriptionSource, position, ...rest } = value as ImageCandidate &
    Record<string, unknown>;
  const text =
    typeof description === "string" &&
    description.length <= MAX_DESCRIPTION_CHARS &&
    typeof descriptionSource === "string" &&
    SOURCES.has(descriptionSource);
  const place =
    isRecord(position) &&
    position.kind === "offset" &&
    typeof position.at === "number" &&
    Number.isSafeInteger(position.at) &&
    position.at >= 0;
  return {
    ...rest,
    ...(text ? { description, descriptionSource } : {}),
    ...(place ? { position: { kind: "offset" as const, at: position.at } } : {}),
  };
}
