import { vi } from "vitest";

import { StdioTransport, type McpRestartGate } from "@adapters/mcp";
import type { McpRequestLogEntry } from "@adapters/mcp";
import type { McpProcessLauncher } from "@application/ports";
import {
  MCP_RESPONSE_BYTES,
  MCP_RESTART_BACKOFF_MS,
  MCP_STOP_TIMEOUT_MS,
  mcpSecretValues,
  type McpServerProfile,
  type McpStdioTransport,
} from "@core/mcp";
import { createFakeMcpProcessLauncher } from "../support/mcpFakeProcess";
import { mcpStdioProfile } from "../support/mcpProfiles";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function transportFor(
  launcher: McpProcessLauncher,
  extra: { restart?: McpRestartGate; now?: () => number; log?: McpRequestLogEntry[] } = {},
  profile: McpServerProfile = mcpStdioProfile("files"),
): StdioTransport {
  return new StdioTransport({
    transport: profile.transport as McpStdioTransport,
    launcher,
    secrets: mcpSecretValues(profile),
    ...(extra.restart ? { restart: extra.restart } : {}),
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.log ? { log: { logResponse: (entry) => extra.log!.push(entry) } } : {}),
  });
}

const request = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: {} });

async function failure(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; message: string };
  }
  throw new Error("expected a failure");
}

describe("StdioTransport", () => {
  it("writes one line per request and answers it by id among foreign lines", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher({ answer: false });
    const transport = transportFor(launcher);

    const pending = transport.send(request(7), new AbortController().signal);
    const child = spawns[0]!.process;
    child.stdout("");
    child.stdout(JSON.stringify({ jsonrpc: "2.0", id: 99, result: { other: true } }));
    child.stdout(
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "sampling/createMessage", result: {} }),
    );
    child.stdout(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" }));
    child.stdout(
      JSON.stringify([
        { jsonrpc: "2.0", id: 8, result: {} },
        { jsonrpc: "2.0", id: 7, result: { ok: 1 } },
      ]),
    );

    expect(await pending).toEqual([{ jsonrpc: "2.0", id: 7, result: { ok: 1 } }]);
    expect(child.written).toEqual([request(7)]);
  });

  it.each([
    ["a line that is not JSON", "not json", "not JSON"],
    ["an overlong line", "x".repeat(MCP_RESPONSE_BYTES + 1), "too large"],
  ])("fails pending requests and stops the process on %s", async (_name, line, text) => {
    const { launcher, spawns } = createFakeMcpProcessLauncher({ answer: false });
    const transport = transportFor(launcher);
    const pending = transport.send(request(2), new AbortController().signal);

    spawns[0]!.process.stdout(line);

    const error = await failure(pending);
    expect(error.code).toBe("mcp-invalid-response");
    expect(error.message).toContain(text);
    expect(spawns[0]!.process.kills).toEqual([false]);
  });

  it("names the executable, not its arguments or secrets, when the command cannot start", async () => {
    const launcher: McpProcessLauncher = {
      spawn: () => {
        throw Object.assign(new Error("spawn s3cret-token ENOENT"), { code: "ENOENT" });
      },
    };

    const error = await failure(
      transportFor(launcher).send(request(1), new AbortController().signal),
    );

    expect(error.code).toBe("mcp-unreachable");
    expect(error.message).toContain('The command "fs-server" could not be started (ENOENT).');
    expect(error.message).toContain("full path");
    expect(error.message).not.toMatch(/Vault|s3cret/);
  });

  it("fails a pending request with the masked last error line when the process exits", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher({ answer: false });
    const log: McpRequestLogEntry[] = [];
    const pending = transportFor(launcher, { log }).send(request(1), new AbortController().signal);
    const child = spawns[0]!.process;

    child.stderr("starting\r\nbad token s3cret-token‮\n");
    child.exit(1);

    const error = await failure(pending);
    expect(error.code).toBe("mcp-unreachable");
    expect(error.message).toContain(
      'The process "fs-server" exited with code 1. Last error output: bad token [redacted]\\u202E',
    );
    expect(log).toEqual([
      expect.objectContaining({
        method: "mcp stderr",
        stderr: "starting\nbad token [redacted]\\u202E\n",
      }),
    ]);
  });

  it("keeps the process when a request is aborted mid-flight", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher({ answer: false });
    const transport = transportFor(launcher);
    const controller = new AbortController();
    const pending = transport.send(request(1), controller.signal);

    controller.abort(new Error("stop"));

    expect((await failure(pending)).message).toBe("stop");
    spawns[0]!.process.stdout(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
    const next = transport.send(request(2), new AbortController().signal);
    spawns[0]!.process.stdout(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { ok: 2 } }));
    expect(await next).toEqual([{ jsonrpc: "2.0", id: 2, result: { ok: 2 } }]);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.process.kills).toEqual([]);
  });

  it("forces the stop only when the process outlives the stop timeout", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher();
    const stubborn = transportFor(launcher);
    const polite = transportFor(launcher);
    await stubborn.send(request(1), new AbortController().signal);
    await polite.send(request(1), new AbortController().signal);

    await runPastDeadline(MCP_STOP_TIMEOUT_MS, async () => {
      await stubborn.close();
      await polite.close();
      spawns[1]!.process.exit(0);
    });

    expect(spawns[0]!.process.kills).toEqual([false, true]);
    expect(spawns[1]!.process.kills).toEqual([false]);
  });

  it("does not spawn again within the restart back-off after a crash", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher();
    const restart: McpRestartGate = { blockedUntil: 0 };
    let now = 1_000;
    const crashed = transportFor(launcher, { restart, now: () => now });
    await crashed.send(request(1), new AbortController().signal);
    spawns[0]!.process.exit(1);

    const reused = await failure(crashed.send(request(2), new AbortController().signal));
    now += MCP_RESTART_BACKOFF_MS - 1;
    const early = await failure(
      transportFor(launcher, { restart, now: () => now }).send(
        request(1),
        new AbortController().signal,
      ),
    );
    now += 1;
    await transportFor(launcher, { restart, now: () => now }).send(
      request(1),
      new AbortController().signal,
    );

    expect(reused.code).toBe("mcp-unreachable");
    expect((reused as { details?: unknown }).details).toEqual({ sessionExpired: true });
    expect(early.message).toContain("restarted after a pause");
    expect(spawns).toHaveLength(2);
  });

  it("launches the stored command with the argument array and the profile variables", async () => {
    const { launcher, spawns } = createFakeMcpProcessLauncher();
    const profile = mcpStdioProfile("files", { cwd: "~/Vault" });

    await transportFor(launcher, {}, profile).send(request(1), new AbortController().signal);

    expect(spawns.map(({ command, args, options }) => ({ command, args, options }))).toEqual([
      {
        command: "/usr/local/bin/fs-server",
        args: ["--root", "~/Vault $HOME", "a b"],
        options: { env: { TOKEN: "s3cret-token", PATH: "/profile/bin" }, cwd: "~/Vault" },
      },
    ]);
  });
});
