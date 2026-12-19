// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { createWorkflowIcon } from "@apps/obsidian/ui/chat/workflow/workflowIcons";
import { toolIconKey } from "@core/agent";

describe("workflow icons", () => {
  it("appends decorative SVG icons with separate shapes and a filled dot", () => {
    const parent = document.createElement("div");
    const calculator = createWorkflowIcon(parent, "calculator", "custom-icon");

    expect(parent.firstElementChild).toBe(calculator);
    expect(calculator.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(calculator.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(calculator.getAttribute("aria-hidden")).toBe("true");
    expect([...calculator.classList]).toEqual(["attest-chat__workflow-icon", "custom-icon"]);
    expect([...calculator.children].map((shape) => shape.localName)).toEqual(["rect", "path"]);
    expect(calculator.querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(5);

    const edit = createWorkflowIcon(parent, "edit");
    expect(edit.querySelectorAll("path")).toHaveLength(2);
    expect(edit.querySelectorAll("path")[1]?.getAttribute("d")).toMatch(/^m/);

    const dot = createWorkflowIcon(parent, "dot");
    expect(dot.querySelector("circle")?.classList.contains("attest-chat__workflow-icon-fill")).toBe(
      true,
    );
  });

  it("returns no icon key for unknown or inherited tool names", () => {
    expect(toolIconKey("run_js")).toBe("calculator");
    expect(toolIconKey("not_a_tool")).toBeUndefined();
    expect(toolIconKey("constructor")).toBeUndefined();
  });
});
