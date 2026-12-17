/**
 * Topbar — the app's one piece of fixed chrome.
 *
 * It replaces the floating toolbar pill, which was a small dense island of
 * unrelated things (menus, undo, a play button, a gear, a health dot, a project
 * name) hovering over the patch. Splitting it in two makes both halves honest:
 * everything about TIME went into the floating transport pill; everything about
 * the DOCUMENT and its STATE lives here, on a rule, out of the stage's way.
 *
 * Left is where you are: brand, the document menus, the breadcrumbs when you are
 * inside a node, and the surface switch. Right is how things are: undo/redo,
 * engine health, the project and offline chips, latency, collaboration, theme,
 * settings. Nothing in the right cluster is louder than the patch.
 */

import { useEffect, useRef, useState } from 'react';
import { Chip, IconButton } from '@openjammer/oj-ui';
import { AppMenuBar } from './AppMenuBar';
import { Breadcrumbs } from '../Toolbar/Breadcrumbs';
import { SurfaceSwitcher } from './SurfaceSwitcher';
import { ThemeToggle } from './ThemeToggle';
import { LatencyChip } from './LatencyChip';
import { CoreAudioChip } from '../CoreStatus/CoreAudioChip';
import { inWebCore, isCoreMode } from '../../core/coreSwitch';
import { WebProjectBar } from '../CoreStatus/WebProjectBar';
import { releaseChromeFocus } from './chromeFocus';
import { EngineHealthPill } from '../EngineHealth/EngineHealthPill';
import { CollabControl } from '../Collab/CollabControl';
import { useHistoryStore } from '../../store/historyStore';
import { useGraphStore } from '../../store/graphStore';
import { resolveNodeDefinition } from '../../engine/registry';
import { describeHistoryEntry } from '../../a11y/historyPhrase';
import { useProjectStore } from '../../store/projectStore';
import { useOnlineStatus } from '../../hooks/usePWA';
import { useAnotherStudioOpen } from './studioPresence';
import { HINTS } from '../../hints';
import './Topbar.css';

const UndoGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M4.4 3.2 1.8 5.8l2.6 2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M2 5.8h7.1a4.2 4.2 0 0 1 0 8.4H5.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
);

const RedoGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M11.6 3.2l2.6 2.6-2.6 2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M14 5.8H6.9a4.2 4.2 0 0 0 0 8.4h3.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
);

/*
 * Settings as SLIDERS, not a cog. A cog's spokes sit one button away from the
 * theme toggle's sun and read as a second sun at 16px — and two suns in a row is
 * exactly the half-second of "wait, what is that" this product does not spend.
 */
const SettingsGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M1.6 4.2h12.8M1.6 8h12.8M1.6 11.8h12.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="5.2" cy="4.2" r="1.9" fill="var(--bg-node-header)" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="10.6" cy="8" r="1.9" fill="var(--bg-node-header)" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="5.2" cy="11.8" r="1.9" fill="var(--bg-node-header)" stroke="currentColor" strokeWidth="1.5" />
    </svg>
);

/** The words on a node's card, for the sentence in an undo tooltip. */
function nodeName(nodeId: string): string | undefined {
    const node = useGraphStore.getState().nodes.get(nodeId);
    return node ? resolveNodeDefinition(node).name : undefined;
}

export function Topbar({ onOpenSettings }: { onOpenSettings: () => void }) {
    // The UNIFIED history — undo here reaches the graph and the timeline alike,
    // which is what a player means by "take that back".
    const canUndo = useHistoryStore((state) => state.cursor > 0);
    const canRedo = useHistoryStore((state) => state.cursor < state.entries.length);
    // U12/HA-09 — the button says WHAT it will take back. The name was always in
    // the store and rendered nowhere, so one Ctrl+Z after a failed port drag
    // could remove a whole rig without ever naming it. "Undo" alone asks the
    // player to remember; "Undo Install beat rig" tells them.
    const undoEntry = useHistoryStore((state) => state.entries[state.cursor - 1]);
    const redoEntry = useHistoryStore((state) => state.entries[state.cursor]);
    const undoLabel = undoEntry ? `Undo ${describeHistoryEntry(undoEntry, nodeName).name}` : 'Undo';
    const redoLabel = redoEntry ? `Redo ${describeHistoryEntry(redoEntry, nodeName).name}` : 'Redo';
    const projectName = useProjectStore((state) => state.name);
    const isOnline = useOnlineStatus();
    /*
     * The sentence that matters most to a performer on a stage with no Wi-Fi —
     * "everything still works" — lived only in a `title`, i.e. on hover, i.e.
     * nowhere on a touch screen and nowhere for anyone not hunting (HA-27). It
     * is IN the chip the first time the chip appears, and after that the player
     * has been told, so it shrinks back to the one word and stops costing width
     * in the status cluster.
     */
    /*
     * Two tabs, one origin-wide `localStorage`, last writer wins — and since a
     * clean boot restores the song from that store, the loser's SONG is what is
     * destroyed. Leader election is the fix and is not here; being told is the
     * part that cannot wait, because "my song vanished" with no word is a
     * failure a performer cannot even report.
     */
    const anotherStudioOpen = useAnotherStudioOpen();
    const webCore = inWebCore();

    const offlineToldRef = useRef(false);
    const [offlineTold, setOfflineTold] = useState(false);
    useEffect(() => {
        if (isOnline || offlineToldRef.current) return;
        offlineToldRef.current = true;
        // Long enough to be read on a dark stage, short enough that the status
        // cluster is not carrying a sentence for the rest of the set.
        const timer = setTimeout(() => setOfflineTold(true), 10_000);
        return () => clearTimeout(timer);
    }, [isOnline]);
    const offlineFirstTime = !isOnline && !offlineTold;

    // A mouse click on any control in here hands focus back to the stage, so bare
    // `Tab` still switches surface afterwards; a keyboard activation keeps focus,
    // so a player traversing the topbar stays where they are.
    return (
        <header className="oj-topbar" onClick={releaseChromeFocus}>
            <div className="oj-topbar__cluster oj-topbar__cluster--left">
                <span className="oj-topbar__brand">OpenJammer</span>
                <AppMenuBar />
                <Breadcrumbs />
            </div>

            <div className="oj-topbar__cluster oj-topbar__cluster--centre">
                <SurfaceSwitcher />
            </div>

            <div className="oj-topbar__cluster oj-topbar__cluster--right">
                <IconButton
                    className="oj-topbar__history"
                    label={undoLabel}
                    hint={{ ...HINTS.undo, hint: undoLabel }}
                    icon={<UndoGlyph />}
                    disabled={!canUndo}
                    onClick={() => useHistoryStore.getState().undo()}
                />
                <IconButton
                    className="oj-topbar__history"
                    label={redoLabel}
                    hint={{ ...HINTS.redo, hint: redoLabel }}
                    icon={<RedoGlyph />}
                    disabled={!canRedo}
                    onClick={() => useHistoryStore.getState().redo()}
                />

                <span className="oj-topbar__rule oj-topbar__history" aria-hidden="true" />

                {isCoreMode() ? (
                    <CoreAudioChip />
                ) : (
                    <>
                        <EngineHealthPill />
                        <LatencyChip onOpenSettings={onOpenSettings} />
                    </>
                )}
                {/* The engine in the page keeps its own projects, and says so itself. */}
                <WebProjectBar />
                {projectName && !webCore && (
                    <Chip hint={HINTS.project} className="oj-topbar__project">
                        {projectName}
                    </Chip>
                )}
                {anotherStudioOpen && !webCore && (
                    <Chip tone="warning" hint={HINTS.secondTab}>
                        2nd tab open
                    </Chip>
                )}
                {!isOnline && (
                    <Chip tone="warning" hint={HINTS.offline}>
                        {offlineFirstTime ? 'Offline — everything still works' : 'Offline'}
                    </Chip>
                )}

                <span className="oj-topbar__rule" aria-hidden="true" />

                <CollabControl />
                <ThemeToggle />
                <IconButton
                    label="Settings"
                    hint={HINTS.settings}
                    icon={<SettingsGlyph />}
                    onClick={() => window.dispatchEvent(new CustomEvent('openjammer:toggle-settings'))}
                />
            </div>
        </header>
    );
}
