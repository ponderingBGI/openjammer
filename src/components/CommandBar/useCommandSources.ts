/**
 * Command sources (U19 → M4)
 *
 * Derives the initial set of {@link Action}s from existing app data and wires
 * them into the {@link register registry} for the lifetime of the mounted
 * command bar:
 *
 * 1. App actions — trivial global toggles dispatched as the same window
 *    CustomEvents the toolbar/menus already listen for (settings, help). These
 *    stay palette-ONLY (`surfaces: ['palette']`): the curated right-click menu
 *    is for new users and need not surface app chrome.
 *
 * The node-add actions are the engine's kinds (`core/kindActions.ts`),
 * registered through the same `commandRegistry` singleton.
 */

import { useEffect } from "react";
import { registerAll } from "../../store/commandRegistry";
import type { Action, ActionCtx, Command } from "../../store/commandRegistry";
import { seedPaletteLearning } from "../../store/paletteLearningSeed";
import { useAiLearningStore } from "../../store/aiLearningStore";
import { getInvoke } from "../../ai/tauri";
import { useEditingContextStore } from "../../store/editingContextStore";
import { applyPianoRollQuantize } from "../PianoRoll/actions";
import { useUiViewStore } from "../../store/uiViewStore";
import { requestNewProject } from "../Shell/newProjectDialog";

/**
 * App-action commands sourced from menus/keybindings where trivially available.
 * These reuse the existing window CustomEvent seam (see App.tsx / HelpPanel.tsx).
 *
 * Left as legacy zero-arg {@link Command}s on purpose: normalisation maps them to
 * `surfaces: ['palette']`, so they appear ONLY in the Ctrl+K palette (the strict
 * SUPERSET) and never clutter the curated right-click menu.
 */
function buildAppCommands(): Array<Command | Action> {
  return [
    {
      id: "pianoroll.quantize",
      title: "Quantize selected notes",
      group: "Piano Roll",
      keywords: ["quantize", "notes", "grid", "swing", "strength"],
      run: () => {
        const surface = useUiViewStore.getState().surface === "pianoroll" ? "pianoroll" : "arrangement";
        applyPianoRollQuantize(useEditingContextStore.getState().viewports[surface].selection.noteIds);
      },
    },
    {
      id: "arrangement.delete-time",
      title: "Delete selected time",
      group: "Arrangement",
      keywords: ["delete", "time", "ripple", "close gap"],
      run: () => {
        window.dispatchEvent(new CustomEvent("openjammer:time-prompt", { detail: { mode: "delete" } }));
      },
    },
    {
      id: "arrangement.insert-time",
      title: "Insert time at playhead",
      group: "Arrangement",
      keywords: ["insert", "time", "ripple", "open gap"],
      run: () => {
        window.dispatchEvent(new CustomEvent("openjammer:time-prompt", { detail: { mode: "insert" } }));
      },
    },
    {
      id: "arrangement.loop-from-selection",
      title: "Loop from time selection",
      group: "Arrangement",
      keywords: ["loop", "range", "selection"],
      run: () => window.dispatchEvent(new CustomEvent("openjammer:loop-from-selection")),
    },
    {
      id: "arrangement.export-song",
      title: "Export song…",
      group: "Arrangement",
      keywords: ["bounce", "render", "master", "wav", "flac", "export"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => window.dispatchEvent(new CustomEvent("openjammer:export-song")),
    },
    {
      id: "app.settings.toggle",
      title: "Open Settings",
      group: "App",
      keywords: ["settings", "preferences", "theme", "audio", "keybindings"],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-settings")),
    },
    {
      id: "app.help.toggle",
      title: "Toggle Help",
      group: "App",
      keywords: ["help", "shortcuts", "keys", "guide"],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-help")),
    },
    {
      // The on-device structured-log surface (L4). Available in every build so
      // a performer can pull up xruns / node faults / MIDI on stage. The AI
      // agent reads the same store via its `get_logs` tool.
      id: "app.devlog.toggle",
      title: "Toggle DevLog",
      group: "App",
      keywords: [
        "devlog",
        "log",
        "logs",
        "debug",
        "console",
        "diagnostics",
        "events",
        "xrun",
      ],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-devlog")),
    },
    {
      // The one-screen audio-health readout (§4) — same diagnostics the AI reads.
      id: "app.audio-health.toggle",
      title: "Audio health",
      group: "App",
      keywords: [
        "audio",
        "health",
        "latency",
        "sound",
        "diagnostics",
        "device",
        "status",
        "no sound",
      ],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-audio-health")),
    },
    {
      // Report a problem (L5/Phase 2) — opens the local diagnostic bundle
      // (DevLog tail + reveal log file + copy diagnostics). Nothing is
      // uploaded; the performer chooses what to share. Wires the previously
      // orphaned `openjammer:report-issue` seam the IssueReporter listens for.
      id: "app.report-issue",
      title: "Report a problem",
      group: "App",
      keywords: [
        "report",
        "issue",
        "bug",
        "problem",
        "diagnostics",
        "log",
        "support",
        "crash",
      ],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:report-issue")),
    },
    {
      // Bring-your-own plugin discovery (§3) — scan installed CLAP/VST3.
      id: "app.plugins.toggle",
      title: "Plugins",
      group: "App",
      keywords: [
        "plugin",
        "plugins",
        "clap",
        "vst",
        "vst3",
        "host",
        "bring your own",
        "effect",
        "instrument",
      ],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-plugins")),
    },
    {
      id: "app.project.new",
      title: "New Project",
      group: "App",
      keywords: ["new", "project", "create", "file"],
      // A direct call, not an event: `openjammer:new-project` had no listener
      // anywhere in the app, so this entry did nothing at all (UX-INV Q4).
      run: () => requestNewProject(),
    },
    {
      // D6 (M7): the Ctrl+K-superset entry into the AuthChooser. Palette-only
      // (a legacy Command → surfaces:['palette']) — the curated right-click
      // menu need not surface AI provider chrome. It opens the AI path's
      // configure flow via a window event the CommandBar listens for.
      id: "app.ai.configure",
      title: "Configure AI provider",
      group: "AI",
      keywords: [
        "ai",
        "auth",
        "provider",
        "key",
        "login",
        "opencode",
        "codex",
        "anthropic",
      ],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:configure-ai")),
    },
  ];
}

/**
 * Agent learning + CLI-parity actions (Phase 4/7). Desktop-only — gated on the
 * capability seam (`caps.agent !== 'none'`) so they never appear in the browser.
 * Thin wrappers over the native `ai_set_learning` / `ai_forget` commands; memory
 * is on by default, and the persistent global brain spans projects.
 */
function buildAiActions(): Action[] {
  const invokeAi = (cmd: string, args?: Record<string, unknown>): void => {
    const invoke = getInvoke();
    if (!invoke) return;
    void invoke(cmd, args ?? {});
  };
  const agentOnly = (ctx: ActionCtx): boolean => ctx.caps.agent !== "none";
  return [
    {
      id: "ai.learning.enable",
      title: "AI: Turn Philia memory on",
      group: "AI",
      keywords: [
        "ai",
        "Philia",
        "learn",
        "memory",
        "remember",
        "persistent",
        "intelligence",
      ],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: agentOnly,
      run: () => {
        invokeAi("ai_set_learning", { enabled: true });
        // Reflect in the "memory: on" footer at once (the host read confirms it).
        useAiLearningStore.getState().setEnabled(true);
      },
    },
    {
      id: "ai.learning.disable",
      title: "AI: Turn Philia memory off",
      group: "AI",
      keywords: ["ai", "Philia", "learn", "memory", "stop", "off", "privacy"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: agentOnly,
      run: () => {
        invokeAi("ai_set_learning", { enabled: false });
        useAiLearningStore.getState().setEnabled(false);
      },
    },
    {
      id: "ai.learning.forget",
      title: "AI: Make Philia forget what it learned",
      group: "AI",
      keywords: ["ai", "Philia", "forget", "memory", "wipe", "reset", "clear"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: agentOnly,
      run: () => invokeAi("ai_forget"),
    },
  ];
}

/**
 * Register the derived command sources for as long as the command bar is
 * mounted. The registry is keyed by id, so this is safe across re-mounts.
 */
export function useCommandSources(): void {
  useEffect(() => {
    // D-LEARN (M7): seed the local frecency floor from Pi memory when the
    // platform's learning ceiling is 'pi-memory'. Additive + no-op on the
    // founder-gated empty stub, so this is always safe (never lowers a score).
    void seedPaletteLearning();
    return registerAll([
      ...buildAppCommands(),
      ...buildAiActions(),
    ]);
  }, []);
}
