import { describe, expect, it, vi } from "vitest";
import { executeTool } from "@core/agent";
import { SaveVaultImageTool } from "@adapters/research-tools/media/SaveVaultImageTool";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";

const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const drawing = {
  width: 100,
  height: 100,
  paths: [{ d: "M10 10 L80 10 L45 90 Z", fill: "#228833" }],
};

function setup(web = true) {
  const artifacts = new AnswerArtifactRegistry();
  const writer = {
    exists: vi.fn(async () => false),
    ensureFolder: vi.fn(async () => {}),
    createBinaryFile: vi.fn(
      async (_path: string, _bytes: Uint8Array, _options: { overwrite: boolean }) => {},
    ),
  };
  const load = vi.fn(async () => ({ ok: true as const, bytes: png, format: "png" as const }));
  const tool = new SaveVaultImageTool({ artifacts, writer, loader: { load }, web });
  const run = (args: Record<string, unknown>) =>
    executeTool(tool, { id: "c", name: "save_vault_image", arguments: args });
  return { artifacts, writer, load, run };
}

describe("save_vault_image", () => {
  it("copies a registered document image and returns its Obsidian embed", async () => {
    const { artifacts, writer, load, run } = setup(false);
    const source = { documentPath: "Notes/Source.md", locator: "fig-1" };
    const [{ handle }] = artifacts.register([
      {
        id: "image",
        origin: "document",
        alt: "Illustration",
        sourceUrl: source.documentPath,
        sourceLabel: "Source",
        vaultSource: source,
      },
    ]);

    expect(await run({ imageId: handle, path: "Pictures/Local.png" })).toEqual({
      ok: true,
      value: { path: "Pictures/Local.png", embed: "![[Pictures/Local.png]]" },
    });
    expect(load).toHaveBeenCalledWith(
      expect.objectContaining({ vaultSource: source }),
      expect.anything(),
    );
    expect(writer.createBinaryFile).toHaveBeenCalledWith("Pictures/Local.png", png, {
      overwrite: false,
    });
  });

  it("draws a standalone SVG without fetching an image", async () => {
    const { writer, load, run } = setup(false);
    expect(await run({ drawing, path: "Pictures/Diagram.svg" })).toMatchObject({
      ok: true,
      value: { embed: "![[Pictures/Diagram.svg]]" },
    });
    const svg = new TextDecoder().decode(writer.createBinaryFile.mock.calls[0][1]);
    expect(svg).toContain('<path d="M10 10 L80 10 L45 90 Z" fill="#228833"');
    expect(load).not.toHaveBeenCalled();
  });

  it("rejects executable markup supplied as drawing data", async () => {
    const { writer, run } = setup();
    expect(
      await run({
        path: "Pictures/Unsafe.svg",
        drawing: { ...drawing, paths: [{ d: 'M0 0" onload="alert(1)' }] },
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid-drawing" } });
    expect(writer.createBinaryFile).not.toHaveBeenCalled();
  });

  it("rejects reserved vault destinations before fetching", async () => {
    const { writer, load, run } = setup();
    expect(
      await run({ url: "https://images.example.org/a.png", path: ".obsidian/a.png" }),
    ).toMatchObject({ ok: false, error: { code: "invalid-path" } });
    expect(load).not.toHaveBeenCalled();
    expect(writer.createBinaryFile).not.toHaveBeenCalled();
  });

  it("blocks fetching a remote image when the chat has no web access", async () => {
    const { load, run } = setup(false);
    expect(await run({ url: "https://images.example.org/a.png", path: "a.png" })).toMatchObject({
      ok: false,
      error: { code: "image-url-not-allowed" },
    });
    expect(load).not.toHaveBeenCalled();
  });

  it("uses the image loader for a public HTTPS address in a web scope", async () => {
    const { writer, load, run } = setup();
    const url = "https://images.example.org/bridge.png";
    expect(await run({ url, path: "Pictures/Bridge.png" })).toMatchObject({
      ok: true,
      value: { embed: "![[Pictures/Bridge.png]]" },
    });
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ fullUrl: url }), expect.anything());
    expect(writer.createBinaryFile).toHaveBeenCalledExactlyOnceWith("Pictures/Bridge.png", png, {
      overwrite: false,
    });
  });

  it("refuses to write when the destination already exists", async () => {
    const { writer, run } = setup();
    writer.exists.mockResolvedValue(true);
    expect(await run({ drawing, path: "Pictures/Diagram.svg" })).toMatchObject({
      ok: false,
      error: { code: "already-exists" },
    });
    expect(writer.createBinaryFile).not.toHaveBeenCalled();
  });

  it("reports write failures without returning a note embed", async () => {
    const { writer, run } = setup();
    writer.createBinaryFile.mockRejectedValue(new Error("Cannot write"));
    expect(await run({ drawing, path: "Pictures/Diagram.svg" })).toMatchObject({
      ok: false,
      error: {
        code: "image-save-failed",
        message: "The image could not be saved to the vault.",
      },
    });
  });
});
