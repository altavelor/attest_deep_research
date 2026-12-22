import type { ChatDisplayMessage } from "@core/conversation/model";
import { readChatAttachments } from "./chatAttachment";

/** Drops the invalid attachments of a stored message and keeps the message. */
export function withValidAttachments(message: ChatDisplayMessage): ChatDisplayMessage {
  const stored: unknown = (message as Partial<ChatDisplayMessage> | null)?.attachments;
  if (stored === undefined) return message;
  const { attachments: _stored, ...rest } = message;
  const attachments = readChatAttachments(stored);
  return attachments.length > 0 ? { ...rest, attachments } : rest;
}
