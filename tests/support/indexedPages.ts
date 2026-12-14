import { chatWebPageFragments, ChatWebPageRetriever } from "@adapters/chat-web";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { webEvidenceId } from "@application/sources";
import type { ChatWebPageInput } from "@core/chat/chatWebPage";
import { executeTool, type Tool } from "@core/agent";
import { fakeChatWebPages } from "./chatWebPagesFake";

const FRAGMENT_CHARS = 100;

/** Writes paragraphs that each become one fragment of a stored page. */
export function paragraphs(count: number, label = "Entry"): string {
  return Array.from(
    { length: count },
    (_, index) => `${label} ${index} lorem ipsum dolor sit amet consectetur adipiscing elit sed.`,
  ).join("\n\n");
}

/** Holds stored chat pages, keyed by address, behind a page retriever and a fresh registry. */
export async function indexedPages(
  contents: Readonly<Record<string, string>>,
  options: { hosts?: readonly string[]; chunkSize?: number; chunkOverlap?: number } = {},
) {
  const webPages = fakeChatWebPages();
  const evidence = new ResearchEvidenceRegistry();
  const chunking = {
    chunkSize: options.chunkSize ?? FRAGMENT_CHARS,
    chunkOverlap: options.chunkOverlap ?? 0,
  };
  const save = (url: string, text: string, overrides: Partial<ChatWebPageInput> = {}) =>
    webPages.save({
      evidenceId: webEvidenceId(url),
      url,
      finalUrl: url,
      title: "Page",
      snippet: "",
      contentType: "text/plain",
      version: "first",
      truncated: false,
      status: "found",
      text,
      ...overrides,
    });
  for (const [url, text] of Object.entries(contents)) await save(url, text);
  const pages = {
    evidence,
    webPages,
    ...(options.hosts ? { hosts: options.hosts } : {}),
  };
  return {
    webPages,
    evidence,
    save,
    pages,
    retriever: new ChatWebPageRetriever({ ...pages, chunking: () => chunking }),
    fragments: async (url: string) => {
      const record = (await webPages.get(webEvidenceId(url)))!;
      return chatWebPageFragments(record, contents[url]!, chunking);
    },
  };
}

/** Runs one call of the tool with a name among the given ones and returns its parsed outcome. */
export async function runTool(
  tools: readonly Tool[],
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; value?: any; error?: { code: string; message: string } }> {
  const tool = tools.find((entry) => entry.definition.function.name === name)!;
  return (await executeTool(tool, { id: "call", name, arguments: args })) as never;
}
