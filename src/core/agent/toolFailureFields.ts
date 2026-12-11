import type { ToolCallDiagnostic } from "@core/diagnostics";
import { safeWebFetchError } from "./webFetchAttribution";

export type ToolFailureFields = Pick<
  ToolCallDiagnostic,
  "errorCode" | "errorStatus" | "errorContentType"
>;

const MAX_CONTENT_TYPE_CHARS = 80;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/iu;

function safeStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

function safeContentType(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length <= MAX_CONTENT_TYPE_CHARS &&
    CONTENT_TYPE.test(value)
    ? value
    : undefined;
}

function withOptional(fields: ToolFailureFields): ToolFailureFields {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as ToolFailureFields;
}

/**
 * Builds the report fields of a failed tool execution from its error code and details. Only a safe
 * code, an HTTP status and a plain media type survive; the message and every other detail are dropped.
 */
export function toolFailureFields(code: unknown, details: unknown): ToolFailureFields {
  const record = typeof details === "object" && details !== null ? details : {};
  return withOptional({
    errorCode: safeWebFetchError(code),
    errorStatus: safeStatus("status" in record ? record.status : undefined),
    errorContentType: safeContentType("contentType" in record ? record.contentType : undefined),
  });
}

/** Reads the failure fields of a stored tool call record, keeping a field only when it passes the same checks as at write time. */
export function readToolFailureFields(call: {
  errorCode?: unknown;
  errorStatus?: unknown;
  errorContentType?: unknown;
}): ToolFailureFields {
  return withOptional({
    errorCode: call.errorCode === undefined ? undefined : safeWebFetchError(call.errorCode),
    errorStatus: safeStatus(call.errorStatus),
    errorContentType: safeContentType(call.errorContentType),
  });
}
