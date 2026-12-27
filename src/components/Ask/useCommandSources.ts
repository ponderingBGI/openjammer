/**
 * Command sources (U19 → M4)
 *
 * Derives the initial set of {@link Action}s from existing app data and wires
 * them into the {@link register registry} for the lifetime of the mounted
 * command bar:
 *
 * 1. App actions — trivial global toggles dispatched as the same window
 *    CustomEvents the toolbar already sends (settings, help). These
 *    are found by name only (`surfaces: ['palette']`): what is offered before a
 *    word is typed is what can be added.
 *
 * The node-add actions are the engine's kinds (`core/kindActions.ts`),
 * registered through the same `commandRegistry` singleton.
 */

import { useEffect } from "react";
import { toast } from "sonner";
import { registerAll } from "../../store/commandRegistry";
import type { Action, Command } from "../../store/commandRegistry";
import { useEditingContextStore } from "../../store/editingContextStore";
import { loopFromSelection, makeRoom, takeTimeOut } from "../../song/editingActions";
import { useTrackLaneViewStore } from "../../store/trackLaneViewStore";
import { toggleDrumRows, toggleStepEntry } from "../PianoRoll/actions";
import { askDesktopProjectOrSay, requestNewProject } from "../Shell/newProjectDialog";
import { keepsSongs, openSongs } from "../Songs/door";
import { newCanvas } from "../../core/newCanvas";
import { bringDesktopSong, pickOldProject } from "../../core/oldProjects";
import { useDesktopOldSong } from "../../core/desktopOldSongStore";
import { readySaveCopy, saveCopy } from "../../core/saveCopy";
import { useExamples, useOtherProjects, useThrownProjects, type OtherProject } from "../Shell/otherProjects";
import { useCoreLibraryPanel } from "../../core/coreLibraryPanel";
import { useCoreLive } from "../../core/coreLiveStore";
import { heldLoopers, loopersIn, toggleLoopers } from "../../core/coreLoopers";
import { useCoreRuntime } from "../../core/coreRuntime";
import { inDesktopCore } from "../../core/coreSwitch";
import { besideNow, stepSong } from "../../core/setList";
import { useCanvasStore } from "../../store/canvasStore";
import { useCoreRelink } from "../Dialogs/coreRelinkStore";
import { CATEGORIES, type Category } from "../../store/setting";
import { useSettingsPanel } from "../Settings/settingsOpen";
import { settingActions } from "../Settings/settings";
import { pickFolder } from "../../folders/folderSource";
import { addFolder } from "../Library/useSound";
import { loadAskWork } from "../../ai/ask/loadWork";
import { useArrangementStore } from "../../store/arrangementStore";
import { playedForSong, useInk } from "../../song/ink";
import { laneCommands, sectionCommands, songCommands, trackCommands } from "./songCommands";
import { keysCommands } from './keysCommands';

/** The settings, and each category of them by its name. */
const settingsPages: readonly Action[] = [{ id: "", name: "Settings", words: ["preferences"] }, ...CATEGORIES.map(({ id, name, words }) => ({ id, name: id === "keys" ? name : `${name} settings`, words }))].map(({ id, name, words }) => ({
  id: `app.settings.${id || "all"}`,
  title: name,
  group: "App",
  aka: [...words],
  keywords: [],
  targets: ["global"],
  surfaces: ["palette"],
  // In no group: what is on it is shown there.
  place: "pages",
  run: () => (id ? useSettingsPanel.getState().show(id as Category) : useSettingsPanel.setState({ open: true, asked: null })),
}));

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
      aka: ["sounds", "samples", "my sounds", "browser", "my recordings", "where are my recordings", "where is my recording"],
      keywords: ["files", "takes", "recordings", "folder"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => useCoreLibraryPanel.getState().show(),
    },
    {
      id: "app.library.folder",
      title: "Add a folder of sounds…",
      group: "App",
      aka: ["add folder", "add my samples", "sample folder"],
      keywords: ["samples", "sounds", "files", "import"],
      targets: ["global"],
      surfaces: ["palette"],
      place: "sounds",
      run: () => void addFolder(pickFolder()),
    },
    ...settingsPages,
    {
      id: "app.help.toggle",
      title: "Help",
      group: "App",
      aka: ["what can i do", "what can i say", "how does this work"],
      keywords: ["help", "shortcuts", "keys", "guide"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () =>
        window.dispatchEvent(new CustomEvent("openjammer:toggle-help")),
    },
    loopersCommand("pause", "Pause loopers", ["hold", "freeze"], ["hold loopers", "pause all loopers"]),
    loopersCommand("resume", "Resume loopers", ["go on", "continue"], ["resume all loopers"]),
    {
      id: "app.missing-samples",
      title: "Find missing samples…",
      group: "App",
      aka: ["relink", "missing files", "missing sounds"],
      keywords: ["sound", "file", "lost", "locate"],
      targets: ["global"],
      surfaces: ["palette"],
      enabled: () => useCoreLive.getState().missing.size > 0,
      run: () => useCoreRelink.getState().show(),
    },
    {
      id: "canvas.ghost",
      title: "Ghost mode",
      group: "Canvas",
      aka: ["see through the cards"],
      keywords: ["transparent", "picture", "video", "glass"],
      targets: ["global"],
      surfaces: ["palette"],
      run: () => useCanvasStore.getState().toggleGhostMode(),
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
      run: () => void requestNewProject(),
    },
    {
      id: "app.ai.configure",
      title: "Who does the asking",
      group: "AI",
      keywords: ["ai", "sign in", "sign out", "account", "provider", "key", "login", "openrouter", "claude", "anthropic", "openai", "model", "assistant", "codex", "chatgpt", "pi", "antigravity", "gemini", "neon", "folder", "permission"],
      run: () => useSettingsPanel.getState().show("assistant"),
    },
  ];
}

/** Every looper at once, held or let go on: one gesture, said by what it does now. */
function loopersCommand(id: "pause" | "resume", title: string, keywords: string[], aka: string[]): Action {
  const session = () => useCoreRuntime.getState().binding?.session;
  return {
    id: `app.loopers.${id}`,
    title,
    group: "App",
    aka,
    keywords: ["looper", "loops", ...keywords],
    targets: ["global"],
    surfaces: ["palette"],
    enabled: () => {
      const now = session();
      return now !== undefined && loopersIn(now).length > 0 && heldLoopers(now).length > 0 === (id === "resume");
    },
    run: () => {
      const now = session();
      if (now) void toggleLoopers(now).then((refused) => { if (refused.length) toast.error("A looper did not take it", { description: refused.join("; ") }); });
    },
  };
}

/** Going to another project, by its name. Every edit is kept by itself, so there is nothing to save. */
export function projectCommands(others: OtherProject[], examples: OtherProject[], thrown: ReturnType<typeof useThrownProjects> = []): Action[] {
  const command = (id: string, title: string, keywords: string[], run: () => void, more: Pick<Action, "aka" | "enabled"> = {}): Action => ({ id: `app.project.${id}`, title, group: "Projects", ...(id === "clear" ? {} : { place: "songs" }), keywords, targets: ["global"], surfaces: ["palette"], run, ...more });
  return [
    command("all", "Songs", ["projects", "recent", "file"], openSongs, { aka: ["all songs", "my songs", "projects", "open", "open project", "recent projects"], enabled: keepsSongs }),
    command("copy", "Save a copy", ["backup", "folder"], () => void saveCopy(), { aka: ["save as", "save project", "save my set", "save my song", "download project"] }),
    command("clear", "Empty the canvas", ["remove everything", "blank"], newCanvas, { aka: ["new canvas", "clear", "clear the canvas", "start over"] }),
    command("old", "Bring in an old project…", ["import", "workflow", "json", "load"], pickOldProject, { aka: ["old project", "import old project", "import an old project", "import workflow"] }),
    command("old-song", "Bring in your old song", ["import", "last"], () => void bringDesktopSong(), { aka: ["old song", "import old song"], enabled: () => useDesktopOldSong.getState().waiting }),
    command("next", "Next song", ["set list", "setlist"], () => void stepSong(1), { aka: ["next track", "skip"], enabled: () => !!besideNow(1) }),
    command("before", "Previous song", ["set list", "setlist"], () => void stepSong(-1), { aka: ["song before", "last song", "previous track"], enabled: () => !!besideNow(-1) }),
    ...others.map(({ id, name, open }) => command(`open.${id}`, `Open ${name}`, ["open", "recent", "project", "song", "next song", "set list", "setlist", "load"], () => void open())),
    ...examples.map(({ id, name, open }) => command(`example.${id}`, `New from ${name}`, ["example", "demo", "template", "start", "new", "project"], () => void open())),
    ...thrown.map(({ id, name, bringBack }) => command(`back.${id}`, `Bring back ${name}`, ["restore", "thrown away", "deleted", "bin", "trash", "song", "project"], bringBack)),
    ...(inDesktopCore() ? [
      command("folder", "Open Project Folder…", ["open", "project", "song", "load"], askDesktopProjectOrSay),
    ] : []),
  ];
}

/**
 * Register the derived command sources for as long as the command bar is
 * mounted. The registry is keyed by id, so this is safe across re-mounts.
 */
export function useCommandSources(): void {
  useEffect(readySaveCopy, []);
  useEffect(() => {
    return registerAll([
      ...buildAppCommands(),
      ...settingActions(),
      ...songCommands(),
      ...keysCommands(),
    ]);
  }, []);
  const others = useOtherProjects();
  const examples = useExamples();
  const thrown = useThrownProjects();
  useEffect(() => registerAll(projectCommands(others, examples, thrown)), [others, examples, thrown]);
  const tracks = useArrangementStore((state) => state.arrangement?.tracks);
  // By name, so that a note more of the same lane changes nothing here.
  const played = useInk((state) => playedForSong(state).join(" "));
  // "Bring back the bass" waits for the bar while the song plays; while it stands it unmutes, whatever muted it.
  const playing = useArrangementStore((state) => state.isPlaying);
  useEffect(() => registerAll([...trackCommands(tracks ?? [], playing), ...(played ? laneCommands() : [])]), [tracks, played, playing]);
  const locations = useArrangementStore((state) => state.arrangement?.locations);
  useEffect(() => registerAll(sectionCommands(locations)), [locations]);
}
