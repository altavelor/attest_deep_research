import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface CheckBundleModule {
  findBundleViolations(bundle: string, maxBundleBytes: number): string[];
}

const specifier = pathToFileURL(resolve("scripts/check-bundle.mjs")).href;
const { findBundleViolations } = (await import(/* @vite-ignore */ specifier)) as CheckBundleModule;

describe("bundle check", () => {
  it("tolerates only window.require of child_process inside a function", () => {
    const bundle = 'function load(){if(ok)return window.require("child_process")}';

    expect(findBundleViolations(bundle, 1_000)).toEqual([]);
  });

  it("still rejects a bare child_process require, a second or missing window.require and other built-ins", () => {
    expect(
      findBundleViolations(
        'window.require("child_process");window.require("child_process")',
        1_000,
      ),
    ).toEqual(['window.require("child_process") appears 2x (expected exactly once)']);
    const bundle = [
      'var a=require("child_process");',
      'var b=host.window.require("child_process");',
      'var c=window.require("fs");',
    ].join("");

    expect(findBundleViolations(bundle, 1_000)).toEqual([
      'require("child_process") appears 2x',
      'window.require("child_process") appears 0x (expected exactly once)',
      'require("fs") appears 1x',
    ]);
  });
});
