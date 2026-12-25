export type ImageDescriptionSource = "alt" | "caption" | "attribute" | "context";

export interface ImageDescriptionInput {
  alt?: string;
  caption?: string;
  title?: string;
  ariaLabel?: string;
  jsonLd?: string;
  before?: string;
  after?: string;
  pageTitle?: string;
}
