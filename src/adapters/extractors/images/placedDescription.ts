import { describeImage, isJunkAlt } from "@core/media";
import {
  markdownImageNeighbours,
  newContextBudget,
  type ContextBudget,
} from "./markdownImageContext";
import type { DocumentImageRef } from "./types";

export interface PlacementContext {
  text: string;
  budget: ContextBudget;
}

export function placementContext(text: string): PlacementContext {
  return { text, budget: newContextBudget() };
}

/**
 * Describes an image from its alt text, or, when that says nothing, from the text around the offset
 * it stood at. Its position is the last character before that offset, so the chunk that holds the
 * text above the image lists it even when that text ends the chunk. An image with no offset gets no
 * position.
 */
export function describePlacement(
  context: PlacementContext | undefined,
  alt: string | undefined,
  offset: number | undefined,
): Pick<DocumentImageRef, "description" | "descriptionSource" | "position"> {
  const placed = offset !== undefined;
  const needsContext = !alt?.trim() || isJunkAlt(alt);
  const description = describeImage({
    ...(alt ? { alt } : {}),
    ...(placed && context && needsContext
      ? markdownImageNeighbours(context.text, offset, offset, context.budget)
      : {}),
  });
  return {
    ...(description
      ? { description: description.text, descriptionSource: description.source }
      : {}),
    ...(placed ? { position: { kind: "offset" as const, at: Math.max(0, offset - 1) } } : {}),
  };
}
