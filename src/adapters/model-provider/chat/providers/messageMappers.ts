import { ChatImagePart, ChatMessage } from "@core/agent";

export function imageDataUrl(image: ChatImagePart): string {
  return `data:${image.mimeType};base64,${image.base64}`;
}

export function mapOpenAiMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        type: "function",
        function: {
          name: toolCall.name,
          arguments: JSON.stringify(toolCall.arguments),
        },
      })),
    };
  }
  if (message.role === "tool") {
    return { role: "tool", content: message.content, tool_call_id: message.toolCallId };
  }
  if (message.role === "user" && message.images && message.images.length > 0) {
    return {
      role: "user",
      content: [
        { type: "text", text: message.content || " " },
        ...message.images.map((image) => ({
          type: "image_url",
          image_url: { url: imageDataUrl(image) },
        })),
      ],
    };
  }
  return { role: message.role, content: message.content };
}
