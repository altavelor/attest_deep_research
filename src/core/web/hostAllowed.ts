/**
 * True when the URL belongs to one of the allowed hosts or their subdomains. An empty
 * allow-list permits every host; an unparsable URL is refused.
 */
export function hostAllowed(url: string, allowedHosts: readonly string[]): boolean {
  if (allowedHosts.length === 0) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}
