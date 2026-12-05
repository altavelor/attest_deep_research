import type { ImageSearchSource } from "@application/ports";
import type { ImageCandidate } from "@core/media";
import { findWebSourceDescriptor, WIKIMEDIA_COMMONS_SOURCE_ID } from "@core/web";

export function imageSearchSource(
  searchImages: ImageSearchSource["searchImages"],
): ImageSearchSource {
  return { descriptor: findWebSourceDescriptor(WIKIMEDIA_COMMONS_SOURCE_ID)!, searchImages };
}

export function providerImage(
  name: string,
  alt: string,
  overrides: Partial<ImageCandidate> = {},
): ImageCandidate {
  return {
    id: `provider:${"x".repeat(90)}:${name}`,
    origin: "provider",
    fullUrl: `https://images.example.org/${name}.jpg`,
    alt,
    sourceUrl: `https://photos.example.org/${name}`,
    sourceLabel: "Photo collection",
    licensed: true,
    licenceName: "CC BY",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    ...overrides,
  };
}
