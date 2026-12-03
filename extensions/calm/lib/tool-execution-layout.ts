/**
 * Zero-height tool-row presentation adapter.
 *
 * registerTool() can lose to another extension under Pi's first-wins tool
 * ownership. This adapter patches ToolExecutionComponent.render so tool
 * rows stay hidden under Calm, with exemptions for presentation-critical
 * tools (like plan_mode_complete) or tools in PI_CALM_VISIBLE_TOOLS.
 *
 * Presentation only. Execution, results, and session storage are unchanged.
 */
import * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import { calmPresentationHides } from "./visibility.ts";

type ToolExecutionPresentation = {
  toolName?: string;
  render(width: number): string[];
};

type RenderFn = (width: number) => string[];

type CalmToolExecutionLayoutPatch = {
  hidesTools: () => boolean;
  isToolVisible: (toolName?: string) => boolean;
};

// Legacy v1 symbol to neutralize any older wrapper in global registry.
const CALM_TOOL_EXECUTION_LAYOUT_PATCH_V1 = Symbol.for(
  "pi-calm:tool-execution-layout:pi-0.81.1",
);

// Versioned symbols: bump when wrapper body changes so upgrades rebind cleanly.
const CALM_TOOL_EXECUTION_LAYOUT_PATCH = Symbol.for(
  "pi-calm:tool-execution-layout:patch:v2",
);
const CALM_TOOL_EXECUTION_LAYOUT_ORIGINAL = Symbol.for(
  "pi-calm:tool-execution-layout:original-render:v2",
);

/** Default tools exempted from Calm hiding because their output is user-facing deliverables. */
export const CALM_VISIBLE_TOOL_NAMES = new Set<string>([
  "plan_mode_complete",
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "todo",
  "TodoWrite",
  "TodoRead",
]);

export function isCalmToolVisible(toolName?: string): boolean {
  if (!toolName) return false;
  if (CALM_VISIBLE_TOOL_NAMES.has(toolName)) return true;
  const envAllowed = process.env.PI_CALM_VISIBLE_TOOLS;
  if (envAllowed) {
    const list = envAllowed.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.includes(toolName)) return true;
  }
  return false;
}

export function installCalmToolExecutionLayout(): void {
  const registry = globalThis as typeof globalThis & {
    [key: symbol]: CalmToolExecutionLayoutPatch | RenderFn | { hidesTools: () => boolean } | undefined;
  };

  // If older v1 patch is registered in this process, neutralize its unconditional hiding
  // so calling through it delegates to the underlying render.
  const v1Patch = registry[CALM_TOOL_EXECUTION_LAYOUT_PATCH_V1];
  if (v1Patch && typeof v1Patch === "object" && "hidesTools" in v1Patch) {
    v1Patch.hidesTools = () => false;
  }

  const hidesTools = (): boolean =>
    calmPresentationHides("assistant-tool-call");

  const ToolExecutionComponent = (
    PiCodingAgent as typeof PiCodingAgent & {
      ToolExecutionComponent?: new (...args: never[]) => ToolExecutionPresentation;
    }
  ).ToolExecutionComponent;
  if (typeof ToolExecutionComponent !== "function") {
    throw new Error("pi-calm requires Pi ToolExecutionComponent");
  }

  const prototype = ToolExecutionComponent.prototype as ToolExecutionPresentation;
  if (typeof prototype.render !== "function") {
    throw new Error("pi-calm requires Pi ToolExecutionComponent.render");
  }

  if (typeof registry[CALM_TOOL_EXECUTION_LAYOUT_ORIGINAL] !== "function") {
    registry[CALM_TOOL_EXECUTION_LAYOUT_ORIGINAL] = prototype.render;
  }

  const existing = registry[CALM_TOOL_EXECUTION_LAYOUT_PATCH] as
    | CalmToolExecutionLayoutPatch
    | undefined;
  const patch: CalmToolExecutionLayoutPatch = existing ?? {
    hidesTools,
    isToolVisible: isCalmToolVisible,
  };
  patch.hidesTools = hidesTools;
  patch.isToolVisible = isCalmToolVisible;
  registry[CALM_TOOL_EXECUTION_LAYOUT_PATCH] = patch;

  const originalRender = registry[CALM_TOOL_EXECUTION_LAYOUT_ORIGINAL] as RenderFn;

  prototype.render = function (this: ToolExecutionPresentation, width: number): string[] {
    if (patch.hidesTools()) {
      if (this.toolName && patch.isToolVisible(this.toolName)) {
        return originalRender.call(this, width);
      }
      return [];
    }
    return originalRender.call(this, width);
  };
}
