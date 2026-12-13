import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const loaderPath =
  /[/\\]@jitl[/\\]quickjs-singlefile-browser-release-sync[/\\]dist[/\\]emscripten-module\.browser-[^/\\]+\.mjs$/;
const wasmStart = "(\`\\0asm";

/** Packs the inline WASM bytes without changing the Emscripten loader or its browser target. */
export const packQuickJs = {
  name: "pack-quickjs",
  setup(build) {
    build.onLoad({ filter: loaderPath }, async ({ path }) => ({
      contents: packQuickJsWasm(await readFile(path, "utf8")),
      loader: "js",
    }));
  },
};

function packQuickJsWasm(source) {
  const start = source.indexOf(wasmStart);
  const decoder = start >= 0 && /[\w$]+$/.exec(source.slice(0, start))?.[0];
  if (!decoder) throw new Error("QuickJS inline WebAssembly payload was not found.");

  const end = literalEnd(source, start + 1);
  if (source[end + 1] !== ")" || source.includes(wasmStart, end)) {
    throw new Error("QuickJS inline WebAssembly payload has an unexpected format.");
  }
  const literal = runInNewContext(source.slice(start + 1, end + 1));
  const bytes = Buffer.alloc(literal.length);
  for (let index = 0; index < literal.length; index++) {
    const code = literal.charCodeAt(index);
    bytes[index] = (~code >> 8) & code;
  }
  const compressed = deflateRawSync(bytes);
  if (!WebAssembly.validate(bytes) || !inflateRawSync(compressed).equals(bytes)) {
    throw new Error("QuickJS inline WebAssembly payload did not survive compression.");
  }
  const payload = JSON.stringify(compressed.toString("base64"));
  return (
    'import { inflateRaw as inflatePackedQuickJs } from "@shared";\n' +
    source.slice(0, start - decoder.length) +
    `inflatePackedQuickJs(Uint8Array.from(atob(${payload}), (char) => char.charCodeAt(0)), { maxOutputLength: ${bytes.length} })` +
    source.slice(end + 2)
  );
}

function literalEnd(source, start) {
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") index++;
    else if (char === "\`") return index;
    else if (char === "$" && source[index + 1] === "{") break;
  }
  throw new Error("QuickJS inline WebAssembly is not a static template literal.");
}
