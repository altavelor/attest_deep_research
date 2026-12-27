import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { settlePageFigures } from "@application/research";
import type { ChatImageStore, PageRenderer } from "@application/ports";
import { ANSWER_FIGURE_FENCE, MAX_ANSWER_FIGURES } from "@core/research/deepResearch";

const URL = "https://docs.example.com/report.pdf";
const owner = { kind: "chat" as const, id: "chat-1" };

const fence = (imageId: string, crop?: number[]) =>
  `\`\`\`${ANSWER_FIGURE_FENCE}\n${JSON.stringify({ imageId, ...(crop ? { crop } : {}) })}\n\`\`\``;

function setup(options: { quota?: number; failing?: number[] } = {}) {
  const registry = new AnswerArtifactRegistry();
  const handles = Array.from({ length: 9 }, (_, index) =>
    registry.registerWebPage({ url: URL, fileBytes: 900, title: "Report" }, index + 1),
  );
  const plain = registry.register([
    {
      id: "https://example.org/a.png",
      origin: "page",
      fullUrl: "https://example.org/a.png",
      alt: "A",
      sourceUrl: "https://example.org/",
      sourceLabel: "Example",
    },
  ])[0]!.handle;
  const render = vi.fn(async (_source: unknown, page: number, _options?: unknown) =>
    options.failing?.includes(page)
      ? ({ ok: false, code: "page-render-failed", message: "no" } as const)
      : ({
          ok: true,
          bytes: new Uint8Array([page]),
          format: "jpeg",
          width: 6,
          height: 8,
        } as const),
  );
  const renderer = { render } as unknown as PageRenderer;
  const saved: string[] = [];
  const store: ChatImageStore = {
    save: vi.fn(async (_owner, id) => {
      if (saved.length >= (options.quota ?? 99)) return false;
      saved.push(id);
      return true;
    }),
    read: vi.fn(),
    remove: vi.fn(),
    adopt: vi.fn(),
    delete: vi.fn(),
    size: vi.fn(),
  };
  let sequence = 0;
  const deps = { registry, renderer, store, owner, newId: () => `stored_${++sequence}` };
  return { registry, handles, plain, render, store, saved, deps };
}

describe("settlePageFigures", () => {
  it("renders and stores the pages an answer places, each once, and nothing it does not", async () => {
    const { registry, handles, plain, render, store, deps } = setup();
    const text = [
      fence(handles[1]!, [0, 0, 0.5, 0.5]),
      fence(handles[1]!),
      fence(plain),
      fence(handles[3]!),
    ].join("\n\n");

    await settlePageFigures(text, deps);

    expect(render.mock.calls.map(([source, page, options]) => [source, page, options])).toEqual([
      [{ kind: "web", url: URL, fileBytes: 900 }, 2, { maxEdge: 1600 }],
      [{ kind: "web", url: URL, fileBytes: 900 }, 4, { maxEdge: 1600 }],
    ]);
    expect(store.save).toHaveBeenCalledWith(owner, "stored_1", new Uint8Array([2]), "image/jpeg");
    expect(registry.figure({ imageId: handles[1]! })).toMatchObject({ chatImage: "stored_1" });
    expect(registry.figure({ imageId: handles[3]! })).toMatchObject({ chatImage: "stored_2" });
    expect(registry.figure({ imageId: handles[0]! })).toBeUndefined();

    await settlePageFigures(text, deps);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("stops at the cap of figures an answer may place", async () => {
    const { handles, render, deps } = setup();
    const text = handles.map((handle) => fence(handle)).join("\n\n");

    await settlePageFigures(text, deps);

    expect(render).toHaveBeenCalledTimes(MAX_ANSWER_FIGURES);

    const failing = setup({ failing: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
    await settlePageFigures(
      failing.handles.map((handle) => fence(handle)).join("\n\n"),
      failing.deps,
    );
    expect(failing.render).toHaveBeenCalledTimes(MAX_ANSWER_FIGURES);
  });

  it("leaves a page unsettled when it cannot be rendered or stored, and does not try it twice", async () => {
    const { registry, handles, render, deps, saved } = setup({ failing: [1], quota: 1 });
    const text = [handles[0]!, handles[0]!, handles[1]!, handles[2]!]
      .map((handle) => fence(handle))
      .join("\n\n");

    await settlePageFigures(text, deps);

    expect(render.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3]);
    expect(saved).toEqual(["stored_1"]);
    expect(registry.figure({ imageId: handles[0]! })).toBeUndefined();
    expect(registry.figure({ imageId: handles[1]! })).toMatchObject({ chatImage: "stored_1" });
    expect(registry.figure({ imageId: handles[2]! })).toBeUndefined();

    const throwing = setup();
    throwing.render.mockRejectedValue(new Error("boom"));
    await settlePageFigures(fence(throwing.handles[0]!), throwing.deps);
    expect(throwing.saved).toEqual([]);

    const late = setup();
    const controller = new AbortController();
    late.render.mockImplementationOnce(async () => {
      controller.abort();
      return { ok: true, bytes: new Uint8Array([1]), format: "jpeg", width: 6, height: 8 } as const;
    });
    await settlePageFigures(fence(late.handles[0]!), {
      ...late.deps,
      signal: controller.signal,
    });
    expect(late.render).toHaveBeenCalledTimes(1);
    expect(late.saved).toEqual([]);

    const stopped = setup();
    await settlePageFigures(fence(stopped.handles[0]!), {
      ...stopped.deps,
      signal: AbortSignal.abort(),
    });
    expect(stopped.render).not.toHaveBeenCalled();
  });
});
