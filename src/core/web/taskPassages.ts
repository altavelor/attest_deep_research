export interface PageExtract {
  offset: number;
  text: string;
}

export interface PageExtractCandidate extends PageExtract {
  preferred?: PageExtract;
  uncut?: true;
}

export function prefixWithinLimit(
  text: string,
  maxChars: number,
  fits: (prefix: string) => boolean,
): string {
  const prefix = (length: number): string => {
    if ((text.codePointAt(length - 1) ?? 0) > 0xffff) length -= 1;
    return text.slice(0, length);
  };
  let low = 0;
  let high = Math.min(text.length, maxChars);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(prefix(middle))) low = middle;
    else high = middle - 1;
  }
  return prefix(low);
}
