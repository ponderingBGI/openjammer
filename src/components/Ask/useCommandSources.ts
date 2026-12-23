/**
 * Command sources (U19 → M4)
 *
 * Derives the initial set of {@link Action}s from existing app data and wires
 * them into the {@link register registry} for the lifetime of the mounted
 * command bar:
 *
 * 1. Node-add actions — one per registered {@link nodeDefinitions} entry that
 *    appears in a user-facing {@link menuCategories} bucket, grouped by the
 *    node's {@link NodeCategory}. (`registry.ts` is imported READ-ONLY.)
 *    M4 promotes these from legacy zero-arg `Command`s into real {@link Action}s
 *    offered on BOTH surfaces (`surfaces: ['palette','menu']`) with a `path` for
 *    the menu's nested categories — so the right-click menu is a FILTERED
 *    PROJECTION of this same registry. `run(ctx)` spawns at the menu's clicked
 *    `ctx.point` (and inside `ctx.node`) when present, else at viewport centre.
 * 2. App actions — trivial global toggles dispatched as the same window
 *    CustomEvents the toolbar/menus already listen for (settings, help). These
 *    stay palette-ONLY (`surfaces: ['palette']`): the curated right-click menu
 *    is for new users and need not surface app chrome.
 *
 * Future AI-generated nodes register through the SAME `commandRegistry`
 * singleton, so they appear on BOTH surfaces automatically without touching
 * this file.
 */

import { useEffect } from "react";
import { nodeDefinitions, menuCategories, getNodeDefinition } from "../../engine/registry";
import type { NodeCategory, NodeType } from "../../engine/types";
import { useGraphStore } from "../../store/graphStore";
import { useCanvasNavigationStore } from "../../store/canvasNavigationStore";
import { registerAll } from "../../store/commandRegistry";
import type { Action, ActionCtx, Command } from "../../store/commandRegistry";
import { useEditingContextStore } from "../../store/editingContextStore";
import { applyPianoRollQuantize } from "../PianoRoll";
import { useUiViewStore } from "../../store/uiViewStore";
import { placeInSight } from "../../utils/canvasInSight";
import { spawnCardSize } from "../../utils/spawnPlacement";
import { requestNewProject } from "../Shell/newProjectDialog";
import { isCoreMode } from "../../core/coreSwitch";

// Human-readable group label per category (matches the menu's casing).
const CATEGORY_LABEL: Record<NodeCategory, string> = {
  instruments: "Instruments",
  input: "Input",
  effects: "Effects",
  routing: "Routing",
  output: "Output",
  utility: "Utility",
  picture: "Pictures",
};

/** The canvas level the user is currently viewing (the default add parent). */
function currentParentId(): string | null {
  return useCanvasNavigationStore.getState().currentViewNodeId;
}

/**
 * Add a node: where the person points, or in the middle of what they see, on
 * the level they look at. Never inside what is selected, though `ctx.node` may
 * be that. The stores are read now, not when the command was offered.
 */
function addNodeFromCtx(type: NodeType, ctx?: ActionCtx): void {
  const parentId = currentParentId();
  const canvasPos = placeInSight(spawnCardSize(type, getNodeDefinition(type).dimensions), parentId, ctx?.point);
  const id = useGraphStore.getState().addNode(type, canvasPos, parentId);
  /*
   * U12 / HA-07 — SELECT what you just made.
   *
   * `addNode`'s returned id was discarded here, and the measured consequence is
   * that a palette add produced no confirmation of any kind: `selected: 0` after
   * every one of seven probes. On a busy canvas — or after a cascade step moved
   * the card away from the point the player was looking at — there was no way to
   * tell WHICH card was new. Selecting it is the visible half of the answer (the
   * live region is the spoken half); it costs nothing, it is what a mouse add
   * would have done, and the ring is already drawn.
   *
   * Not part of the same history entry on purpose: selection is view state, and
   * an undo that also had to restore a selection is a bigger promise than this
   * needs to make.
   */
  useGraphStore.getState().selectNode(id);
}

/**
 * Build the node-add actions. Only node types surfaced in `menuCategories`
 * become actions — internal/visual helper types (e.g. `*-visual`,
 * `canvas-input`) are intentionally excluded, exactly as the right-click menu
 * excludes them.
 *
 * Each is a real {@link Action} offered on BOTH surfaces: `targets` cover the
 * canvas point + selection the menu carries, and `path` places it in the menu's
 * nested category. The id stays `node.add.<type>` (so `frecencyKey === id` is
 * unchanged across M2's learning).
 */
function buildNodeActions(): Action[] {
  // On the core the menu lists the engine's kinds instead (`core/kindActions.ts`).
  if (isCoreMode()) return [];
  const userFacingTypes = new Set<NodeType>(
    menuCategories.flatMap((category) => category.items)
  );

  const result: Action[] = [];
  for (const type of userFacingTypes) {
    const def = nodeDefinitions[type];
    if (!def) continue;
    const label = CATEGORY_LABEL[def.category] ?? def.category;
    result.push({
      id: `node.add.${type}`,
      title: `Add ${def.name}`,
      group: label,
      path: [label],
      keywords: [
        def.type,
        def.category,
        def.description,
        "add",
        "node",
        "create",
      ],
      targets: ["global", "canvasPoint", "selection"],
      surfaces: ["palette", "menu"],
      run: (ctx) => addNodeFromCtx(type, ctx),
    });
  }
  return result;
}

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
      run: () => requestNewProject("new"),
    },
    {
      id: "app.ai.configure",
      title: "Who does the asking",
      group: "AI",
      keywords: ["ai", "sign in", "sign out", "account", "provider", "key", "login", "openrouter", "claude", "anthropic", "openai", "model"],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:configure-ai")),
    },
  ];
}

/**
 * Register the derived command sources for as long as the command bar is
 * mounted. The registry is keyed by id, so this is safe across re-mounts.
 */
export function useCommandSources(): void {
  useEffect(() => {
    return registerAll([
      ...buildNodeActions(),
      ...buildAppCommands(),
    ]);
  }, []);
}
