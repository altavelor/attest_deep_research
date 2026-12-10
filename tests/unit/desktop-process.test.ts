import { afterEach, vi } from "vitest";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

import { Platform } from "../support/obsidian";
import { loadDesktopProcessApi, MCP_EXIT_CLOSE_GRACE_MS } from "@apps/obsidian/desktopProcess";
import { createFakeNodeChild } from "../support/mcpFakeProcess";
import { runPastDeadline } from "../support/timers";

function stubDesktop(spawn: (...args: unknown[]) => unknown) {
  const require = vi.fn(() => ({ spawn }));
  vi.stubGlobal("window", { require, process: { env: { PATH: "/usr/bin", HOME: "/home/u" } } });
  return require;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Platform.isDesktopApp = true;
});

describe("loadDesktopProcessApi", () => {
  it("stays unavailable off the desktop app without touching window.require", () => {
    const require = stubDesktop(vi.fn());
    Platform.isDesktopApp = false;

    expect(loadDesktopProcessApi()).toBeUndefined();
    expect(require).not.toHaveBeenCalled();
  });

  it("spawns the exact command without a shell and lets profile variables win", () => {
    const node = createFakeNodeChild(42);
    const spawn = vi.fn(() => node.child);
    const require = stubDesktop(spawn);
    const args = ["--root", "~/Vault $HOME"];

    const child = loadDesktopProcessApi()!.spawn("npx", args, {
      env: { PATH: "/profile/bin" },
      cwd: "/work",
    });
    const lines: string[] = [];
    child.onStdoutLine((line) => {
      lines.push(line);
      throw new Error("listener failure");
    });
    node.fire("stdout:data", new TextEncoder().encode('{"id":1}\r\n{"id"'));
    child.write('{"id":2}');
    const exits: (number | null)[] = [];
    child.onExit((code) => exits.push(code));
    node.fire("error", new Error("kill EPERM"));

    expect(require).toHaveBeenCalledWith("child_process");
    expect(spawn).toHaveBeenCalledWith("npx", ["--root", "~/Vault $HOME"], {
      env: { PATH: "/profile/bin", HOME: "/home/u" },
      cwd: "/work",
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(lines).toEqual(['{"id":1}']);
    expect(node.written).toEqual(['{"id":2}\n']);
    expect(exits).toEqual([]);
  });

  it("reports the exit once after the streams closed or the grace elapsed, keeping late output", async () => {
    const node = createFakeNodeChild(5);
    stubDesktop(() => node.child);
    const child = loadDesktopProcessApi()!.spawn("server", [], { env: {} });
    const events: string[] = [];
    child.onStdoutLine((line) => events.push(line));
    child.onExit((code) => events.push(`exit ${code}`));

    const beforeGrace = await runPastDeadline(MCP_EXIT_CLOSE_GRACE_MS, async () => {
      node.fire("exit", 0);
      node.fire("stdout:data", new TextEncoder().encode('{"id":1}\n{"id":2}'));
      return [...events];
    });
    const afterGrace = [...events];
    node.fire("close", 0);

    expect(beforeGrace).toEqual(['{"id":1}']);
    expect(afterGrace).toEqual(['{"id":1}', '{"id":2}', "exit 0"]);
    expect(events).toEqual(afterGrace);
  });

  it("finishes on close before the grace and reports nothing more when it elapses", async () => {
    const node = createFakeNodeChild(5);
    stubDesktop(() => node.child);
    const child = loadDesktopProcessApi()!.spawn("server", [], { env: {} });
    const exits: (number | null)[] = [];
    child.onExit((code) => exits.push(code));

    const pending = await runPastDeadline(MCP_EXIT_CLOSE_GRACE_MS, async () => {
      node.fire("exit", 3);
      node.fire("close", 3);
      return vi.getTimerCount();
    });

    expect(exits).toEqual([3]);
    expect(pending).toBe(0);
  });

  it("reports a launch error once as an exit and swallows broken pipes", () => {
    const node = createFakeNodeChild(undefined);
    stubDesktop(() => node.child);
    const child = loadDesktopProcessApi()!.spawn("missing", [], { env: {} });
    const exits: (number | null)[] = [];
    const stderr: string[] = [];
    child.onExit((code) => exits.push(code));
    child.onStderr((chunk) => stderr.push(chunk));

    node.fire("stdin:error", new Error("write EPIPE"));
    node.fire(
      "error",
      Object.assign(new Error("spawn /Users/me/bin/missing ENOENT"), {
        code: "ENOENT",
        path: "/Users/me/bin/missing",
        spawnargs: ["--token", "abc"],
      }),
    );
    node.fire("close", 1);
    child.write("{}");
    child.kill(true);

    expect(exits).toEqual([null]);
    expect(stderr).toEqual(["The process failed (ENOENT).\n"]);
    expect(node.written).toEqual([]);
    expect(node.child.kill).not.toHaveBeenCalled();
  });
});
