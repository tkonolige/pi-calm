/**
 * Zero-height custom-entry presentation adapter.
 *
 * Extensions such as pi-antigravity-bridge render display-only tool activity
 * (e.g. `agy-native-event` for `search_web`, `agy-poll-run`) via
 * `pi.appendEntry()` + `pi.registerEntryRenderer()`, which Pi mounts as
 * `CustomEntryComponent` rather than `ToolExecutionComponent`.
 *
 * `CustomEntryComponent` is not re-exported from `@earendil-works/pi-coding-agent`,
 * so this adapter hooks `InteractiveMode.prototype.addCustomEntryToChat` and
 * patches `CustomEntryComponent.prototype.render` (never `Container.prototype`)
 * on first sight. Because the component stays mounted in `chatContainer` and
 * only returns `[]` while Calm is active, toggling `/calm off` or running
 * `/export` cleanly restores every entry.
 *
 * Presentation only. Session entries and export/share content are unchanged.
 */
import * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import { isCalmToolVisible } from "./tool-execution-layout.ts";
import {
  CALM_SYNTHETIC_PRESENTATION_TYPE,
  calmPresentationHides,
} from "./visibility.ts";

type CustomEntryLike = {
  customType?: string;
  data?: unknown;
};

type CustomEntryComponentLike = {
  entry?: CustomEntryLike;
  render(width: number): string[];
};

type RenderFn = (width: number) => string[];

type AddCustomEntryFn = (entry: CustomEntryLike) => void;

type InteractiveModeCustomEntryHost = {
  chatContainer?: {
    children?: unknown[];
  };
};

type CalmCustomEntryLayoutPatch = {
  hidesCustomEntries: () => boolean;
  isCustomEntryVisible: (entry?: CustomEntryLike) => boolean;
};

const CALM_CUSTOM_ENTRY_ADD_ORIGINAL = Symbol.for(
  "pi-calm:custom-entry-layout:original-addCustomEntryToChat:v1",
);
const CALM_CUSTOM_ENTRY_RENDER_ORIGINAL = Symbol.for(
  "pi-calm:custom-entry-layout:original-render:v1",
);
const CALM_CUSTOM_ENTRY_PATCH = Symbol.for(
  "pi-calm:custom-entry-layout:patch:v1",
);

export function isCalmCustomEntryVisible(entry?: CustomEntryLike): boolean {
  if (!entry) return false;
  if (entry.customType === CALM_SYNTHETIC_PRESENTATION_TYPE) return true;
  if (entry.customType === "agy-native-event") {
    const data = entry.data as { name?: unknown } | undefined;
    const toolName = typeof data?.name === "string" ? data.name : undefined;
    return isCalmToolVisible(toolName);
  }
  return false;
}

function patchCustomEntryPrototype(
  component: CustomEntryComponentLike,
  registry: Record<symbol, unknown>,
  patch: CalmCustomEntryLayoutPatch,
): void {
  const proto = Object.getPrototypeOf(component) as
    | CustomEntryComponentLike
    | null;
  if (
    !proto ||
    proto === Object.prototype ||
    proto === Container.prototype ||
    typeof proto.render !== "function"
  ) {
    return;
  }

  if (typeof registry[CALM_CUSTOM_ENTRY_RENDER_ORIGINAL] !== "function") {
    registry[CALM_CUSTOM_ENTRY_RENDER_ORIGINAL] = proto.render;
  }

  const originalRender = registry[
    CALM_CUSTOM_ENTRY_RENDER_ORIGINAL
  ] as RenderFn;

  proto.render = function (
    this: CustomEntryComponentLike,
    width: number,
  ): string[] {
    if (patch.hidesCustomEntries() && !patch.isCustomEntryVisible(this.entry)) {
      return [];
    }
    return originalRender.call(this, width);
  };
}

export function installCalmCustomEntryLayout(): void {
  const registry = globalThis as typeof globalThis & Record<symbol, unknown>;

  const hidesCustomEntries = (): boolean =>
    calmPresentationHides("custom-entry");

  const InteractiveMode = PiCodingAgent.InteractiveMode;
  if (typeof InteractiveMode !== "function") {
    throw new Error("pi-calm requires Pi InteractiveMode");
  }

  const prototype = InteractiveMode.prototype as unknown as {
    addCustomEntryToChat?: AddCustomEntryFn;
  };
  if (typeof prototype.addCustomEntryToChat !== "function") {
    throw new Error(
      "pi-calm requires Pi InteractiveMode.addCustomEntryToChat",
    );
  }

  if (typeof registry[CALM_CUSTOM_ENTRY_ADD_ORIGINAL] !== "function") {
    registry[CALM_CUSTOM_ENTRY_ADD_ORIGINAL] = prototype.addCustomEntryToChat;
  }

  const existing = registry[CALM_CUSTOM_ENTRY_PATCH] as
    | CalmCustomEntryLayoutPatch
    | undefined;
  const patch: CalmCustomEntryLayoutPatch = existing ?? {
    hidesCustomEntries,
    isCustomEntryVisible: isCalmCustomEntryVisible,
  };
  patch.hidesCustomEntries = hidesCustomEntries;
  patch.isCustomEntryVisible = isCalmCustomEntryVisible;
  registry[CALM_CUSTOM_ENTRY_PATCH] = patch;

  const originalAddCustomEntryToChat = registry[
    CALM_CUSTOM_ENTRY_ADD_ORIGINAL
  ] as AddCustomEntryFn;

  prototype.addCustomEntryToChat = function (
    this: InteractiveModeCustomEntryHost,
    entry: CustomEntryLike,
  ): void {
    originalAddCustomEntryToChat.call(this, entry);

    const children = this.chatContainer?.children;
    if (!Array.isArray(children)) return;

    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i] as CustomEntryComponentLike | undefined;
      if (child && typeof child === "object" && child.entry === entry) {
        patchCustomEntryPrototype(child, registry, patch);
        break;
      }
    }
  };
}
