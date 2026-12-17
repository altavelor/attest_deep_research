import { MCP_ARGUMENTS_JSON_CHARS } from "./limits";
import { isRecord } from "./values";

const TYPE_CHECKS: Record<string, (value: unknown) => boolean> = {
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number" && Number.isFinite(value),
  integer: (value) => typeof value === "number" && Number.isInteger(value),
  boolean: (value) => typeof value === "boolean",
  array: (value) => Array.isArray(value),
  object: isRecord,
};

/**
 * Checks model arguments against the top level of an untrusted input schema:
 * required properties are present and declared properties of a simple type have
 * a value of that type. Returns the first problem, or undefined when none is found.
 */
export function validateMcpArguments(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): string | undefined {
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const name of required) {
    if (typeof name === "string" && !Object.prototype.hasOwnProperty.call(args, name)) {
      return `Missing required property "${name}".`;
    }
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const requiredNames = new Set(required);
  for (const [name, value] of Object.entries(args)) {
    if (!Object.prototype.hasOwnProperty.call(properties, name)) continue;
    if (value === null && !requiredNames.has(name)) continue;
    const declared = properties[name];
    const type = isRecord(declared) ? declared.type : undefined;
    const check = typeof type === "string" ? TYPE_CHECKS[type] : undefined;
    if (check && !check(value)) return `Property "${name}" must be of type ${type as string}.`;
  }
  return undefined;
}

/**
 * Tells whether model arguments stay within the size an MCP call may send. The
 * walk counts keys, strings and nodes without serializing and stops as soon as the
 * budget is spent, so an oversized or deeply nested value costs little.
 */
export function mcpArgumentsWithinLimit(
  args: Record<string, unknown>,
  limit = MCP_ARGUMENTS_JSON_CHARS,
): boolean {
  const pending: unknown[] = [args];
  let size = 0;
  while (pending.length > 0) {
    const node = pending.pop();
    size += typeof node === "string" ? node.length + 2 : 4;
    if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        size += key.length + 3;
        if (size > limit) return false;
        pending.push(child);
      }
    }
    if (size > limit) return false;
  }
  return true;
}
