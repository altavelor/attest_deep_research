import {
  moveWithinStage,
  orderByStage,
  planStages,
  sourceBlocker,
} from "@core/research/deepResearch";

describe("research plan stages", () => {
  it("groups by level and lists enabled predecessors once in original plan order", () => {
    const nodes = [
      { branchId: "final", dependsOn: ["compare", "notes"], enabled: true },
      { branchId: "notes", dependsOn: [], enabled: true },
      { branchId: "check", dependsOn: ["sources"], enabled: true },
      { branchId: "context", dependsOn: [], enabled: true },
      { branchId: "compare", dependsOn: ["sources", "notes"], enabled: true },
      { branchId: "sources", dependsOn: [], enabled: true },
      { branchId: "disabled", dependsOn: ["context"], enabled: false },
    ];

    expect(planStages(nodes)).toEqual([
      { level: 0, nodes: [nodes[1], nodes[3], nodes[5]], after: [] },
      { level: 1, nodes: [nodes[2], nodes[4], nodes[6]], after: ["notes", "sources"] },
      { level: 2, nodes: [nodes[0]], after: ["notes", "compare"] },
    ]);
  });

  it("sorts by level without changing node order within either stage or mutating the input", () => {
    const nodes = Object.freeze([
      { branchId: "d", dependsOn: ["a"] },
      { branchId: "b", dependsOn: [] },
      { branchId: "c", dependsOn: ["b"] },
      { branchId: "a", dependsOn: [] },
    ]);

    expect(orderByStage(nodes)).toEqual([nodes[1], nodes[3], nodes[0], nodes[2]]);
  });
});

describe("research plan source blocker", () => {
  const nodes = [
    { branchId: "notes", dependsOn: [], enabled: true },
    { branchId: "compare", dependsOn: ["notes"], enabled: true },
    { branchId: "disabled", dependsOn: ["compare"], enabled: false },
    { branchId: "other", dependsOn: [], enabled: false },
  ];

  it("blocks a direct cycle", () => {
    expect(sourceBlocker(nodes, "notes", "compare")).toBe("cycle");
  });

  it("blocks a transitive cycle through retained disabled edges", () => {
    expect(sourceBlocker(nodes, "notes", "disabled")).toBe("cycle");
  });

  it("blocks a disabled source for an enabled item", () => {
    expect(sourceBlocker(nodes, "compare", "other")).toBe("disabled");
  });

  it("allows a disabled item to select an unrelated disabled source", () => {
    expect(sourceBlocker(nodes, "disabled", "other")).toBeNull();
  });
});

describe("moving within a research plan stage", () => {
  const nodes = Object.freeze([
    { branchId: "a", dependsOn: [] },
    { branchId: "d", dependsOn: ["a"] },
    { branchId: "b", dependsOn: [] },
    { branchId: "e", dependsOn: ["b"] },
    { branchId: "c", dependsOn: [] },
  ]);

  it("moves up within the existing stage slots and clamps before its first row", () => {
    expect(moveWithinStage(nodes, "c", 1)).toEqual([
      nodes[0],
      nodes[1],
      nodes[4],
      nodes[3],
      nodes[2],
    ]);
    expect(moveWithinStage(nodes, "c", -1)).toEqual([
      nodes[4],
      nodes[1],
      nodes[0],
      nodes[3],
      nodes[2],
    ]);
  });

  it("clamps after the last row and keeps an unchanged order intact", () => {
    expect(moveWithinStage(nodes, "a", 4)).toEqual([
      nodes[2],
      nodes[1],
      nodes[4],
      nodes[3],
      nodes[0],
    ]);
    expect(moveWithinStage(nodes, "c", 4)).toBe(nodes);
    expect(moveWithinStage(nodes, "missing", 0)).toBe(nodes);
    const withUnresolvedSource = [...nodes, { branchId: "f", dependsOn: ["unresolved"] }];
    expect(moveWithinStage(withUnresolvedSource, "unresolved", 0)).toBe(withUnresolvedSource);
  });
});
