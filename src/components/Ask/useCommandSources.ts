/**
 * Command sources (U19 → M4)
 *
 * Derives the initial set of {@link Action}s from existing app data and wires
 * them into the {@link register registry} for the lifetime of the mounted
 * command bar:
 *
 * 1. App actions — trivial global toggles dispatched as the same window
 *    CustomEvents the toolbar/menus already listen for (settings, help). These
 *    are found by name only (`surfaces: ['palette']`): what is offered before a
 *    word is typed is what can be added.
 *
 * The node-add actions are the engine's kinds (`core/kindActions.ts`),
 * registered through the same `commandRegistry` singleton.
 */

import { useEffect } from "react";
import { registerAll } from "../../store/commandRegistry";
import type { Action, Command } from "../../store/commandRegistry";
import { useEditingContextStore } from "../../store/editingContextStore";
import { loopFromSelection, makeRoom, takeTimeOut } from "../../song/editingActions";
import { useTrackLaneViewStore } from "../../store/trackLaneViewStore";
import { toggleDrumRows, toggleStepEntry } from "../PianoRoll/actions";
import { askDesktopProjectOrSay, requestNewProject } from "../Shell/newProjectDialog";
import { useExamples, useOtherProjects, type OtherProject } from "../Shell/otherProjects";
import { useCoreLibraryPanel } from "../../core/coreLibraryPanel";
import { inDesktopCore } from "../../core/coreSwitch";
import { useSettingsPanel, type SettingsPart } from "../Settings/settingsOpen";
import { loadAskWork } from "../../ai/ask/loadWork";
import { openAsk } from "./openAsk";
import { useArrangementStore } from "../../store/arrangementStore";
import { playedOn, useInk } from "../../song/ink";
import { laneCommands, sectionCommands, songCommands, trackCommands } from "./songCommands";
import { keysCommands } from './keysCommands';

/** A page of the settings, by its name. */
const settings = (title: string, page: SettingsPart, keywords: string[], aka: string[] = []): Action => ({
  id: `app.settings.${page}`,
  title,
  group: "App",
  aka,
  keywords,
  targets: ["global"],
  surfaces: ["palette"],
  run: () => useSettingsPanel.getState().show(page),
});

/** What needs something chosen is offered only once it is. */
const hasChosenTime = () => useEditingContextStore.getState().viewports.arrangement.selection.timeRange !== null;
const isInsideClip = () => useTrackLaneViewStore.getState().inside !== null;

/**
 * App-action commands sourced from menus/keybindings where trivially available.
 * These reuse the existing window CustomEvent seam (see App.tsx / HelpPanel.tsx).
 *
 * Left as legacy zero-arg {@link Command}s on purpose: normalisation maps them to
 * `surfaces: ['palette']`, so they appear ONLY in the Ctrl+K palette (the strict
 * SUPERSET) and never clutter what is offered where a hand points.
 */
export function buildAppCommands(): Array<Command | Action> {
  return [
    {
      id: "pianoroll.drums",
      title: "Drum rows",
      group: "Inside a clip",
      keywords: ["drums", "kit", "keys", "rows", "names"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: isInsideClip,
      run: toggleDrumRows,
    },
    {
      id: "pianoroll.step-entry",
      title: "Step entry",
      group: "Inside a clip",
      keywords: ["step", "type", "notes", "letters"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: isInsideClip,
      run: toggleStepEntry,
    },
    {
      id: "arrangement.delete-time",
      title: "Take the chosen time out",
      group: "Arrangement",
      keywords: ["delete", "cut", "remove", "selected", "ripple", "close gap"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: hasChosenTime,
      run: takeTimeOut,
    },
    {
      id: "arrangement.insert-time",
      title: "Make room in the song",
      group: "Arrangement",
      keywords: ["insert", "time", "bar", "silence", "space", "ripple", "open gap"],
      run: makeRoom,
    },
    {
      id: "arrangement.loop-from-selection",
      title: "Loop from time selection",
      group: "Arrangement",
      keywords: ["loop", "range", "selection"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: hasChosenTime,
      run: () => loopFromSelection(),
    },
    {
      id: "arrangement.export-song",
      title: "Export song",
      group: "Arrangement",
      aka: ["mixdown", "bounce", "render"],
      keywords: ["master", "wav", "flac", "export", "save", "download"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => window.dispatchEvent(new CustomEvent("openjammer:export-song")),
    },
    {
      id: "arrangement.export-as",
      title: "Export song as…",
      group: "Arrangement",
      keywords: ["bounce", "render", "flac", "mp3", "export mp3", "bit depth", "sample rate", "tail", "format"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => window.dispatchEvent(new CustomEvent("openjammer:export-as")),
    },
    {
      id: "canvas.tidy",
      title: "Tidy up",
      group: "Canvas",
      keywords: ["tidy", "clean up", "arrange", "align", "layout", "sort", "order"],
      run: () => void loadAskWork().then(({ runAskTool }) => runAskTool("edit", { lines: "tidy" }, { label: "Tidy up" })),
    },
    {
      id: "app.library",
      title: "Library",
      group: "App",
      aka: ["sounds", "samples", "my sounds", "browser"],
      keywords: ["files", "takes", "recordings", "folder"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => useCoreLibraryPanel.getState().show(),
    },
    settings("Settings", "appearance", ["preferences", "theme", "colours", "colors"]),
    settings("Audio settings", "audio", ["sound card", "audio device", "output device", "input device", "audio interface", "buffer size", "latency"]),
    settings("Shortcuts", "keybindings", ["keybindings", "hotkeys", "remap", "change shortcut"], ["keyboard shortcuts"]),
    settings("Updates", "updates", ["check for updates", "new version", "version"]),
    {
      id: "app.help.toggle",
      title: "Help",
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
      title: "DevLog",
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
      id: "app.project.new",
      title: "New Project",
      group: "App",
      keywords: ["new", "project", "song", "new song", "create", "file"],
      // The one before is kept.
      aka: ["clear everything", "delete everything", "remove everything", "clear the canvas", "clear canvas", "empty canvas", "start fresh", "new song"],
      targets: ["global"],
      // A direct call, not an event: `openjammer:new-project` had no listener
      // anywhere in the app, so this entry did nothing at all (UX-INV Q4).
      run: () => requestNewProject(),
    },
    {
      id: "app.ai.configure",
      title: "Who does the asking",
      group: "AI",
      keywords: ["ai", "sign in", "sign out", "account", "provider", "key", "login", "openrouter", "claude", "anthropic", "openai", "model"],
      run: () => openAsk({ who: true }),
    },
  ];
}

/** Going to another project, by its name. Every edit is kept by itself, so there is nothing to save. */
export function projectCommands(others: OtherProject[], examples: OtherProject[]): Action[] {
  const command = (id: string, title: string, keywords: string[], run: () => void): Action => ({ id: `app.project.${id}`, title, group: "Projects", keywords, targets: ["global"], surfaces: ["palette"], run });
  return [
    ...others.map(({ id, name, open }) => command(`open.${id}`, `Open ${name}`, ["open", "recent", "project", "song", "next song", "set list", "setlist", "load"], open)),
    ...examples.map(({ id, name, open }) => command(`example.${id}`, `New from ${name}`, ["example", "demo", "template", "start", "new", "project"], open)),
    ...(inDesktopCore() ? [
      command("folder", "Open Project Folder…", ["open", "project", "song", "load"], () => askDesktopProjectOrSay("open")),
    ] : []),
  ];
}

/**
 * Register the derived command sources for as long as the command bar is
 * mounted. The registry is keyed by id, so this is safe across re-mounts.
 */
export function useCommandSources(): void {
  useEffect(() => {
    return registerAll([
      ...buildAppCommands(),
      ...songCommands(),
      ...keysCommands(),
    ]);
  }, []);
  const others = useOtherProjects();
  const examples = useExamples();
  useEffect(() => registerAll(projectCommands(others, examples)), [others, examples]);
  const tracks = useArrangementStore((state) => state.arrangement?.tracks);
  // By name, so that a note more of the same lane changes nothing here.
  const played = useInk((state) => playedOn(state).join(" "));
  useEffect(() => registerAll([...trackCommands(tracks ?? []), ...(played ? laneCommands() : [])]), [tracks, played]);
  const locations = useArrangementStore((state) => state.arrangement?.locations);
  useEffect(() => registerAll(sectionCommands(locations)), [locations]);
}
