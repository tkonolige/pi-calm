/**
 * pi-calm — conversation-only transcript presentation for the Pi coding agent.
 *
 * Ported from Firstmate's `/calm` extension (kunchenguid/firstmate) for general
 * use. On by default. Preference persists under the Pi agent dir.
 *
 * While active:
 *   - genuine user prompts stay visible
 *   - genuine assistant text stays visible
 *   - Pi's built-in Working... activity is always visible and cannot be turned off
 *   - thinking / CoT blocks are hidden by default; `/calm thinking` shows them
 *   - all tool shells (built-in and user-defined) are removed from the transcript
 *   - operational user rows marked with U+2063 envelopes render at zero height
 *
 * Presentation only. Delivery, tool execution, model context, session storage,
 * and /export /share content are unchanged. Export/share briefly restore stock
 * rendering for the serialization pass.
 *
 * Install:
 *   pi install /absolute/path/to/calm-mode
 *   # or copy extensions/calm → ~/.pi/agent/extensions/calm
 *   # or: pi -e ./extensions/calm/index.ts
 *
 * Usage:
 *   /calm on           Calm on, thinking hidden
 *   /calm thinking     Calm on, toggle thinking / CoT
 *   /calm off          Calm off
 *
 * Verified against Pi 0.81.1–0.82.1. Adapters probe the exact APIs they patch
 * and degrade independently if a future Pi removes a seam.
 */
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getKeybindings, type AutocompleteItem } from "@earendil-works/pi-tui";
import { installCalmAssistantLayout } from "./lib/assistant-layout.ts";
import { installCalmCustomEntryLayout } from "./lib/custom-entry-layout.ts";
import { installCalmOperationalUserLayout } from "./lib/operational-user-layout.ts";
import { installCalmToolExecutionLayout } from "./lib/tool-execution-layout.ts";
import { installCalmWorkingLock } from "./lib/working-lock.ts";
import {
  applyCalmPreference,
  CALM_PRESENTATION_EVENT,
  DEFAULT_CALM_PREFERENCE,
  getCalmPreference,
  parseCalmPreference,
  registerSyntheticPresentation,
  serializeCalmPreference,
  setCalmStockExportRendering,
  type CalmPreference,
} from "./lib/visibility.ts";

// Each presentation adapter probes the exact Pi API it patches. If a future Pi
// removes that API, only the affected adapter degrades.
function installCalmPresentationAdapter(name: string, install: () => void): void {
  try {
    install();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(
      `pi-calm: ${name} presentation adapter unavailable, skipping. ${reason}`,
    );
  }
}

function describeCalmState(preference: CalmPreference): string {
  if (!preference.active) return "Calm off — ordinary transcript restored";
  if (preference.thinking) {
    return "Calm on — tools hidden, thinking shown";
  }
  return "Calm on — tools and thinking hidden";
}

const CALM_COMMAND_ARGUMENTS: AutocompleteItem[] = [
  {
    value: "on",
    label: "on",
    description: "Enable Calm and hide thinking",
  },
  {
    value: "thinking",
    label: "thinking",
    description: "Keep Calm on and toggle thinking / CoT",
  },
  {
    value: "off",
    label: "off",
    description: "Disable Calm",
  },
];

export function getCalmArgumentCompletions(
  argumentPrefix: string,
): AutocompleteItem[] | null {
  const prefix = argumentPrefix.trimStart().toLowerCase();
  // This command intentionally has exactly one argument.
  if (prefix.includes(" ")) return null;
  const matches = CALM_COMMAND_ARGUMENTS.filter((item) =>
    item.value.startsWith(prefix),
  );
  return matches.length > 0 ? matches : null;
}

// --- Live thinking status line (Working row) --------------------------------
const MAX_SNIPPET_LEN = 80;
let lastShownSnippet: string | undefined;

function getLatestThinkingIntent(text: string): string | undefined {
  const lines = text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (lines.length === 0) return undefined;

  // Filler/backtracking utterances to skip.
  const FILLER_RE =
    /^(hmm|uh|um|wait\.?|ok\.?$|okay\.?$|no\.?$|nope|actually\.?$|well\.?$|so\.?$|let's see|i see|oh\.?$|right\.?$|yeah\.?$|yes\.?$|huh|err|maybe\.?|alternatively|or perhaps|on second thought)\b/i;
  const MIN_LEN = 6;

  // Walk backwards; prefer the most recent substantive thought.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.length < MIN_LEN) continue;
    if (FILLER_RE.test(line)) continue;
    return line;
  }

  // Ultimate fallback.
  return lines[lines.length - 1];
}

function truncateSnippet(snippet: string): string {
  return snippet.length > MAX_SNIPPET_LEN
    ? snippet.slice(0, MAX_SNIPPET_LEN - 1) + "…"
    : snippet;
}

function getLatestThinkingSnippet(message: { content?: unknown[] }): string | undefined {
  if (!Array.isArray(message.content)) return undefined;
  const blocks = message.content.filter(
    (b): b is { type: string; thinking?: string; text?: string } =>
      typeof b === "object" &&
      b !== null &&
      (b as { type?: unknown }).type === "thinking",
  );
  if (blocks.length === 0) return undefined;
  const latest = blocks[blocks.length - 1];
  const text = (latest.thinking ?? latest.text ?? "").trimEnd();
  if (!text) return undefined;
  const intent = getLatestThinkingIntent(text);
  return intent ? truncateSnippet(intent) : undefined;
}

function maybeRestoreWorkingMessage(ctx: { ui: ExtensionCommandContext["ui"] }, always = false): void {
  if (always || lastShownSnippet !== undefined) {
    lastShownSnippet = undefined;
    ctx.ui.setWorkingMessage();
  }
}

export default function (pi: ExtensionAPI) {
  installCalmPresentationAdapter("collapsed-thinking", installCalmAssistantLayout);
  installCalmPresentationAdapter(
    "operational-user-row",
    installCalmOperationalUserLayout,
  );
  // Hide every tool row regardless of which extension owns the tool.
  installCalmPresentationAdapter("tool-row", installCalmToolExecutionLayout);
  // Hide custom entry rows (e.g. agy-native-event, agy-poll-run) unless exempted.
  installCalmPresentationAdapter("custom-entry-row", installCalmCustomEntryLayout);
  // Working... is non-optional chrome for this package.
  installCalmPresentationAdapter("working-lock", installCalmWorkingLock);

  // Live thinking line in the always-visible Working row.
  pi.on("message_update", async (event, ctx) => {
    if (!ctx.hasUI) return;
    const pref = getCalmPreference();
    if (!pref.active || pref.thinking) return;

    const snippet = getLatestThinkingSnippet(event.message);
    if (snippet && snippet !== lastShownSnippet) {
      lastShownSnippet = snippet;
      ctx.ui.setWorkingMessage(snippet);
    }
  });

  pi.on("message_end", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    maybeRestoreWorkingMessage(ctx);
  });

  pi.on("turn_end", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    maybeRestoreWorkingMessage(ctx, true);
  });

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    maybeRestoreWorkingMessage(ctx, true);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    maybeRestoreWorkingMessage(ctx, true);
  });

  let exportRendering = false;
  let removeTerminalInputHandler: (() => void) | undefined;

  // Persist under the Pi agent dir so the preference survives sessions.
  // Override with PI_CALM_PREFERENCE_PATH if needed.
  const preferencePath =
    process.env.PI_CALM_PREFERENCE_PATH ||
    resolve(getAgentDir(), "calm");

  const loadCalmPreference = (): CalmPreference => {
    try {
      return parseCalmPreference(readFileSync(preferencePath, "utf8"));
    } catch {
      // Missing file → default on.
      return { ...DEFAULT_CALM_PREFERENCE };
    }
  };

  const persistCalmPreference = (preference: CalmPreference): void => {
    mkdirSync(dirname(preferencePath), { recursive: true });
    const temporaryPath = `${preferencePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporaryPath, serializeCalmPreference(preference), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporaryPath, preferencePath);
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  };

  const publishPresentationState = (): void => {
    const preference = getCalmPreference();
    pi.events.emit(CALM_PRESENTATION_EVENT, {
      active: preference.active,
      thinking: preference.thinking,
      stockExportRendering: exportRendering,
    });
  };

  const applyAndRefresh = (
    preference: CalmPreference,
    ctx: ExtensionCommandContext | { ui: ExtensionCommandContext["ui"] },
  ): void => {
    applyCalmPreference(preference);
    publishPresentationState();
    // Working... is always forced on.
    ctx.ui.setWorkingVisible(true);
    // When calm hides thinking we blank the collapsed label; otherwise restore
    // Pi's default so expanded CoT / labels render normally.
    // Toggle the label once so existing AssistantMessageComponent rows re-run
    // updateContent through the calm patch (setHiddenThinkingLabel re-renders).
    const calmQuietThinking = preference.active && !preference.thinking;
    ctx.ui.setHiddenThinkingLabel(calmQuietThinking ? undefined : "");
    ctx.ui.setHiddenThinkingLabel(calmQuietThinking ? "" : undefined);
    ctx.ui.setStatus("pi-calm", undefined);

    // Rebuild controllable rows, preserve Ctrl+O expansion state.
    const expanded = ctx.ui.getToolsExpanded();
    ctx.ui.setToolsExpanded(!expanded);
    ctx.ui.setToolsExpanded(expanded);
    // Clear any custom working message when calm state changes.
    maybeRestoreWorkingMessage(ctx, true);
  };

  const setPreference = (
    preference: CalmPreference,
    ctx: ExtensionCommandContext,
    notify = true,
  ): void => {
    persistCalmPreference(preference);
    applyAndRefresh(preference, ctx);
    if (notify && ctx.hasUI) {
      ctx.ui.notify(describeCalmState(preference), "info");
    }
  };

  registerSyntheticPresentation(pi);

  pi.on("session_start", (_event, ctx) => {
    exportRendering = false;
    setCalmStockExportRendering(false);
    applyAndRefresh(loadCalmPreference(), ctx);
    removeTerminalInputHandler?.();

    // Debounce Ctrl+T because terminals can emit the same sequence twice.
    let lastToggleTime = 0;
    const TOGGLE_DEBOUNCE_MS = 300;
    removeTerminalInputHandler = ctx.ui.onTerminalInput((data) => {
      // Intercept Ctrl+T to toggle calm on/off.
      if (getKeybindings().matches(data, "app.thinking.toggle")) {
        const now = Date.now();
        if (now - lastToggleTime < TOGGLE_DEBOUNCE_MS) {
          return { consume: true };
        }
        lastToggleTime = now;
        const current = getCalmPreference();
        if (current.active) {
          setPreference({ active: false, thinking: false }, ctx);
        } else {
          setPreference({ active: true, thinking: false }, ctx);
        }
        return { consume: true };
      }

      if (!getKeybindings().matches(data, "tui.input.submit")) {
        return undefined;
      }

      const input = ctx.ui.getEditorText().trim();
      if (
        input !== "/share" &&
        input !== "/export" &&
        !input.startsWith("/export ")
      ) {
        return undefined;
      }

      // Briefly restore stock rendering so export/share capture full chrome.
      exportRendering = true;
      setCalmStockExportRendering(true);
      publishPresentationState();
      setTimeout(() => {
        exportRendering = false;
        setCalmStockExportRendering(false);
        publishPresentationState();
        // Force controllable rows to rebuild, then restore Ctrl+O state.
        const expanded = ctx.ui.getToolsExpanded();
        ctx.ui.setToolsExpanded(!expanded);
        ctx.ui.setToolsExpanded(expanded);
        // Re-assert Working... after export serialization.
        ctx.ui.setWorkingVisible(true);
      }, 0);

      // Do not consume the submit key; Pi still needs to execute /share or /export.
      return undefined;
    });
  });

  pi.registerCommand("calm", {
    description:
      "Calm transcript: /calm on, /calm thinking, or /calm off. Working... always stays on.",
    getArgumentCompletions: getCalmArgumentCompletions,
    handler: async (args, ctx) => {
      const argument = args.trim().toLowerCase();
      const current = getCalmPreference();

      if (argument === "on") {
        // /calm on always means Calm on with thinking hidden.
        setPreference({ active: true, thinking: false }, ctx);
        return;
      }

      if (argument === "thinking") {
        // /calm thinking enables Calm and toggles CoT visibility.
        setPreference(
          {
            active: true,
            thinking: current.active ? !current.thinking : true,
          },
          ctx,
        );
        return;
      }

      if (argument === "off") {
        setPreference({ active: false, thinking: false }, ctx);
        return;
      }

      if (ctx.hasUI) {
        ctx.ui.notify(
          "Usage: /calm on | /calm thinking | /calm off",
          "warning",
        );
      }
    },
  });
}
