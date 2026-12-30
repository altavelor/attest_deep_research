import { boundMcpValue, revealMcpHiddenChars } from "./display";
import { MCP_STORED_TEXT_CHARS } from "./limits";
import { redactMcpSecrets } from "./profile";
import { clip, isRecord } from "./values";

export interface McpResultLink {
  uri: string;
  name?: string;
}

export interface McpResourceBlob {
  uri: string;
  mimeType?: string;
  bytes: number;
}

export interface McpPromptMessage {
  role: string;
  text: string;
}

export interface McpShapedResult {
  isError: boolean;
  text: string;
  structured?: unknown;
  truncated: boolean;
  omitted?: { images: number; audio: number };
  links?: McpResultLink[];
  blobs?: McpResourceBlob[];
  messages?: McpPromptMessage[];
}

const MAX_BLOCKS = 1_000;
const MAX_LINKS = 50;
const MAX_ROLE_CHARS = 32;
const MAX_MIME_CHARS = 200;

/**
 * Turns an untrusted `tools/call` result into bounded data for the model. Text
 * blocks and serialized structured content share one limit, applied only after the
 * given secrets are masked; media is only counted and resources keep their address.
 */
export function shapeMcpToolResult(
  result: unknown,
  limit: number,
  secrets: readonly string[] = [],
): McpShapedResult {
  const mask = (value: string) => redactMcpSecrets(value, secrets);
  const record = isRecord(result) ? result : {};
  const content = Array.isArray(record.content) ? record.content : [];
  let text = "";
  let truncated = content.length > MAX_BLOCKS;
  let images = 0;
  let audio = 0;
  const links: McpResultLink[] = [];
  for (const block of content.slice(0, MAX_BLOCKS)) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") {
      const blockText = mask(block.text);
      if (text.length + blockText.length > limit) {
        text += blockText.slice(0, limit - text.length);
        truncated = true;
      } else {
        text += blockText;
      }
    } else if (block.type === "image") {
      images += 1;
    } else if (block.type === "audio") {
      audio += 1;
    } else {
      const link = resourceLink(block, mask);
      if (link && links.length < MAX_LINKS) links.push(link);
      else if (link) truncated = true;
    }
  }
  const shaped: McpShapedResult = { isError: record.isError === true, text, truncated };
  if (isRecord(record.structuredContent)) {
    const bounded = boundMcpValue(record.structuredContent, mask);
    const json = JSON.stringify(bounded.value);
    const room = Math.max(0, limit - text.length);
    if (bounded.clipped || json.length > room) shaped.truncated = true;
    if (json.length <= room) shaped.structured = bounded.value;
    else if (room > 0) shaped.structured = json.slice(0, room);
  }
  if (images > 0 || audio > 0) shaped.omitted = { images, audio };
  if (links.length > 0) shaped.links = links;
  return shaped;
}

/** Joins the text blocks of a shaped tool result with its structured content serialized after them. */
export function mcpResultText(shaped: Pick<McpShapedResult, "text" | "structured">): string {
  if (shaped.structured === undefined) return shaped.text;
  const structured =
    typeof shaped.structured === "string" ? shaped.structured : JSON.stringify(shaped.structured);
  return shaped.text ? `${shaped.text}\n${structured}` : structured;
}

function resourceLink(
  block: Record<string, unknown>,
  mask: (value: string) => string,
): McpResultLink | undefined {
  const source =
    block.type === "resource_link" ? block : block.type === "resource" ? block.resource : undefined;
  if (!isRecord(source) || typeof source.uri !== "string") return undefined;
  return {
    uri: clip(mask(source.uri), MCP_STORED_TEXT_CHARS),
    ...(typeof source.name === "string"
      ? { name: clip(mask(source.name), MCP_STORED_TEXT_CHARS) }
      : {}),
  };
}

/**
 * Turns an untrusted `prompts/get` result into bounded data for the model. Each
 * text message becomes a separate entry with its server-claimed role, so server text
 * cannot fake another role; media is counted and secrets are masked before the limit.
 */
export function shapeMcpPromptResult(
  result: unknown,
  limit: number,
  secrets: readonly string[] = [],
): McpShapedResult {
  const mask = (value: string) => redactMcpSecrets(value, secrets);
  const record = isRecord(result) ? result : {};
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const budget = new BoundedText(limit, messages.length > MAX_BLOCKS);
  const entries: McpPromptMessage[] = [];
  let images = 0;
  let audio = 0;
  const links: McpResultLink[] = [];
  for (const message of messages.slice(0, MAX_BLOCKS)) {
    if (!isRecord(message)) continue;
    const blocks = Array.isArray(message.content) ? message.content : [message.content];
    const role =
      typeof message.role === "string"
        ? clip(revealMcpHiddenChars(mask(message.role)), MAX_ROLE_CHARS)
        : "";
    for (const block of blocks.slice(0, MAX_BLOCKS)) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        const before = budget.value.length;
        budget.add(mask(block.text));
        entries.push({ role, text: budget.value.slice(before) });
      } else if (block.type === "image") {
        images += 1;
      } else if (block.type === "audio") {
        audio += 1;
      } else {
        const link = resourceLink(block, mask);
        if (link && links.length < MAX_LINKS) links.push(link);
        else if (link) budget.truncated = true;
      }
    }
  }
  const shaped: McpShapedResult = { isError: false, text: "", truncated: budget.truncated };
  if (entries.length > 0) shaped.messages = entries;
  if (images > 0 || audio > 0) shaped.omitted = { images, audio };
  if (links.length > 0) shaped.links = links;
  return shaped;
}

/**
 * Turns an untrusted `resources/read` result into bounded data for the model.
 * Text contents are joined within the limit after masking secrets; a binary
 * content is never decoded or passed on, only described by address, type and size.
 */
export function shapeMcpResourceResult(
  result: unknown,
  limit: number,
  secrets: readonly string[] = [],
): McpShapedResult {
  const mask = (value: string) => redactMcpSecrets(value, secrets);
  const record = isRecord(result) ? result : {};
  const contents = Array.isArray(record.contents) ? record.contents : [];
  const text = new BoundedText(limit, contents.length > MAX_BLOCKS);
  const blobs: McpResourceBlob[] = [];
  for (const content of contents.slice(0, MAX_BLOCKS)) {
    if (!isRecord(content)) continue;
    if (typeof content.text === "string") {
      text.add(`${text.empty ? "" : "\n\n"}${mask(content.text)}`);
    } else if (typeof content.blob === "string") {
      if (blobs.length >= MAX_LINKS) {
        text.truncated = true;
        continue;
      }
      blobs.push({
        uri: typeof content.uri === "string" ? clip(mask(content.uri), MCP_STORED_TEXT_CHARS) : "",
        ...(typeof content.mimeType === "string"
          ? { mimeType: clip(mask(content.mimeType), MAX_MIME_CHARS) }
          : {}),
        bytes: Math.floor((content.blob.length * 3) / 4),
      });
    }
  }
  const shaped: McpShapedResult = { isError: false, text: text.value, truncated: text.truncated };
  if (blobs.length > 0) shaped.blobs = blobs;
  return shaped;
}

class BoundedText {
  value = "";
  empty = true;

  constructor(
    private readonly limit: number,
    public truncated: boolean,
  ) {}

  add(part: string): void {
    this.empty = false;
    if (this.value.length + part.length > this.limit) {
      this.value += part.slice(0, Math.max(0, this.limit - this.value.length));
      this.truncated = true;
    } else {
      this.value += part;
    }
  }
}
