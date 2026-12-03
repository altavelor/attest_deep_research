const VERBATIM_ATTRIBUTE = "data-attest-verbatim";

/** Marks a region whose text is read as written, so no later pass over the answer rewrites it. */
export function markVerbatim(element: Element): void {
  element.setAttribute(VERBATIM_ATTRIBUTE, "");
}

/** Tells whether an element is a verbatim region or lies inside one. */
export function isVerbatim(element: Element): boolean {
  return element.closest(`[${VERBATIM_ATTRIBUTE}]`) !== null;
}
