import { layoutPlanMap } from "@apps/obsidian/ui/chat/deep-research/researchPlanMapLayout";
import { researchBranch, researchPlan } from "../support/deepResearch";

const writingOnly = { hypothesisCycles: null, reviewRounds: null, checkpoints: [] };
const twoFinals = { hypothesisCycles: 1, reviewRounds: null, checkpoints: [0, 1] };

describe("research plan map layout", () => {
  it("places a report beside a single stage and omits disabled contributions", () => {
    const plan = researchPlan([researchBranch(1), researchBranch(2, { enabled: false })]);
    const { nodes, finals, edges, gates } = layoutPlanMap(plan, "ltr", writingOnly);
    expect(finals.map(({ stage }) => stage)).toEqual(["writing"]);
    const [report] = finals;
    expect(gates).toEqual([]);
    expect(report!.x).toBeGreaterThan(nodes[0]!.x + nodes[0]!.width);
    expect(report!.width).toBe(120);
    expect(edges.map(({ from, to, kind }) => [from, to, kind])).toEqual([
      ["branch-1", ":writing", "report"],
    ]);
  });

  it("places each review gate between stages and routes through the hypothesis check and report review before writing", () => {
    const plan = researchPlan([researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })]);
    const { nodes, finals, gates, edges } = layoutPlanMap(plan, "ltr", twoFinals);
    const [hypotheses, writing] = finals;
    expect(finals.map(({ stage, y, width, height }) => [stage, y, width, height])).toEqual([
      ["hypotheses", hypotheses!.y, 120, hypotheses!.height],
      ["writing", hypotheses!.y, 120, hypotheses!.height],
    ]);
    expect(writing!.x).toBeGreaterThan(hypotheses!.x + hypotheses!.width);
    expect(gates.map(({ level, x, top, bottom }) => [level, x, top, bottom])).toEqual([
      [
        0,
        (nodes[0]!.x + nodes[0]!.width + nodes[1]!.x) / 2,
        hypotheses!.y,
        hypotheses!.y + hypotheses!.height,
      ],
      [
        1,
        (nodes[1]!.x + nodes[1]!.width + hypotheses!.x) / 2,
        hypotheses!.y,
        hypotheses!.y + hypotheses!.height,
      ],
    ]);
    expect(edges.filter(({ kind }) => kind === "report").map(({ to, end }) => [to, end.x])).toEqual(
      [
        [":hypotheses", hypotheses!.x],
        [":hypotheses", hypotheses!.x],
      ],
    );
    const final = edges.find(({ from }) => from === ":hypotheses")!;
    expect([final.to, final.end.x]).toEqual([":writing", writing!.x]);
    expect(final.path).toMatch(new RegExp(`^M ${hypotheses!.x + hypotheses!.width} `));

    const reviewed = layoutPlanMap(plan, "ltr", { ...twoFinals, reviewRounds: 2 });
    expect(reviewed.finals.map(({ stage }) => stage)).toEqual(["hypotheses", "review", "writing"]);
    expect(
      reviewed.edges.filter(({ kind }) => kind === "final").map(({ from, to }) => `${from}${to}`),
    ).toEqual([":hypotheses:review", ":review:writing"]);
    const reviewOnly = layoutPlanMap(plan, "ltr", { ...writingOnly, reviewRounds: 2 });
    expect(reviewOnly.finals.map(({ stage }) => stage)).toEqual(["review", "writing"]);
    expect(reviewOnly.edges.filter(({ kind }) => kind === "report").map(({ to }) => to)).toEqual([
      ":review",
      ":review",
    ]);
  });

  it("keeps stored item numbers while placing branches in stage and within-stage order", () => {
    const plan = researchPlan([
      researchBranch(1, { dependsOn: ["branch-3"] }),
      researchBranch(2),
      researchBranch(3),
    ]);

    const { nodes } = layoutPlanMap(plan, "ltr", writingOnly);
    expect(nodes.map(({ number }) => number)).toEqual([2, 3, 1]);
    expect(nodes[0]!.x).toBe(nodes[1]!.x);
    expect(nodes[0]!.y).toBeLessThan(nodes[1]!.y);
    expect(nodes[1]!.x).toBeLessThan(nodes[2]!.x);
  });

  it("routes each skipping edge through an unoccupied slot in every crossed column", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2),
      researchBranch(3),
      researchBranch(4),
      researchBranch(5, {
        dependsOn: ["branch-1", "branch-2", "branch-3"],
        handoffFrom: ["branch-1", "branch-2", "branch-3"],
      }),
      researchBranch(6, {
        dependsOn: ["branch-1", "branch-4", "branch-5"],
        handoffFrom: ["branch-1", "branch-4", "branch-5"],
      }),
    ]);
    const { nodes, edges } = layoutPlanMap(plan, "ltr", writingOnly);
    expect(new Set(nodes.map(({ x }) => x)).size).toBe(3);
    expect(edges.filter((edge) => edge.kind !== "report")).toHaveLength(6);
    expect(edges.filter((edge) => edge.kind === "report")).toHaveLength(6);

    const longPlan = researchPlan([
      ...plan.branches,
      researchBranch(7, { dependsOn: ["branch-1", "branch-4", "branch-6", "branch-4"] }),
    ]);
    const layout = layoutPlanMap(longPlan, "ltr", writingOnly);
    const [middle, next] = layout.nodes.slice(4, 6);
    expect(layout.edges.filter((edge) => edge.kind !== "report")).toHaveLength(9);
    const routed = layout.edges.filter((edge) => edge.kind === "report");
    const endpoints = routed.map((edge) => edge.end.y).sort((a, b) => a - b);
    expect(endpoints.every((y, i) => i === 0 || y - endpoints[i - 1]! >= 6)).toBe(true);
    for (const edge of routed) {
      const spans = [...edge.path.matchAll(/ (-?[\d.]+) (-?[\d.]+)H (-?[\d.]+)/g)];
      for (const [, start, lane] of spans) {
        const crossed = layout.nodes.filter((node) => node.x === Number(start));
        expect(crossed.length).toBeGreaterThan(0);
        for (const box of crossed) {
          expect(Number(lane) < box.y || Number(lane) > box.y + box.height).toBe(true);
        }
      }
    }
    for (const [to, crossed] of [
      ["branch-6", [middle!]],
      ["branch-7", [middle!, next!]],
    ] as const) {
      const skipping = layout.edges.filter(
        (edge) => edge.to === to && ["branch-1", "branch-4"].includes(edge.from),
      );
      expect(skipping).toHaveLength(2);
      const slots = skipping.map(({ path, kind }) => {
        expect(kind).toBe(to === "branch-6" ? "handoff" : "wait");
        const spans = [...path.matchAll(/ (-?[\d.]+) (-?[\d.]+)H (-?[\d.]+)/g)];
        expect(spans).toHaveLength(crossed.length);
        return spans.map(([, start, lane, end], index) => {
          const box = crossed[index]!;
          expect([Number(start), Number(end)]).toEqual([box.x, box.x + box.width]);
          expect(Number(lane) < box.y || Number(lane) > box.y + box.height).toBe(true);
          return Number(lane);
        });
      });
      for (const [index, lane] of slots[0]!.entries()) {
        expect(lane).not.toBe(slots[1]![index]);
      }
    }
  });

  it("mirrors node boxes and edge endpoints for a right-to-left plan map", () => {
    const plan = researchPlan([researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })]);
    const left = layoutPlanMap(plan, "ltr", twoFinals);
    const right = layoutPlanMap(plan, "rtl", twoFinals);
    expect([right.width, right.height]).toEqual([left.width, left.height]);
    expect(right.nodes).toEqual(
      left.nodes.map((node) => ({ ...node, x: left.width - node.x - node.width })),
    );
    expect(right.finals).toEqual(
      left.finals.map((node) => ({ ...node, x: left.width - node.x - node.width })),
    );
    expect(right.gates).toEqual(left.gates.map((gate) => ({ ...gate, x: left.width - gate.x })));
    expect(right.edges[0]!.end.x).toBe(left.width - left.edges[0]!.end.x);
    const [source, target] = right.nodes;
    const wait = right.edges[0]!;
    expect(wait.end.x).toBeGreaterThan(target!.x + target!.width);
    expect(wait.path).toMatch(new RegExp(`^M ${source!.x} .* ${wait.end.x} ${wait.end.y}$`));
  });

  it("maintains report edge order when a new branch joins edges already crossing columns", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2),
      researchBranch(3, { dependsOn: ["branch-2"] }),
      researchBranch(4, { dependsOn: ["branch-3"] }),
    ]);
    const { edges } = layoutPlanMap(plan, "ltr", writingOnly);
    const reportEdge = (id: number) =>
      edges.find(({ from, kind }) => kind === "report" && from === `branch-${id}`)!;
    const through = reportEdge(1);
    const joining = reportEdge(3);
    const lastLane = (path: string) => Number([...path.matchAll(/ ([\d.]+)H /g)].at(-1)![1]);
    expect(lastLane(through.path)).toBeLessThan(lastLane(joining.path));
    expect(through.end.y).toBeLessThan(joining.end.y);
  });
});
