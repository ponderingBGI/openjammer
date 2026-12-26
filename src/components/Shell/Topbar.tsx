/**
 * Topbar: the few controls that are not the canvas, in its two top corners,
 * with nothing behind them. The canvas runs on underneath.
 *
 * Left is the project: the name of the app, which steps back to all the songs,
 * and the way out of a node when inside one. Right is one
 * glyph, which opens the same way into the project, sharing and help. What can
 * be taken back shows once there is something, with the line of every step
 * beside it (`components/Steps`), and so does anything that is wrong. What is fine says nothing.
 */

import { useEffect, useRef, useState } from 'react';
import { Chip, Hint, IconButton, IconFolder } from '@openjammer/oj-ui';
import { SetList } from './SetList';
import { Breadcrumbs } from '../Toolbar/Breadcrumbs';
import { CoreAudioChip } from '../CoreStatus/CoreAudioChip';
import { WebProjectBar } from '../CoreStatus/WebProjectBar';
import { BackToNow, StepsButton } from '../Steps/StepsButton';
import { releaseChromeFocus } from './chromeFocus';
import { CollabControl } from '../Collab/CollabControl';
import { useSettingsPanel } from '../Settings/settingsOpen';
import { useHistoryStore } from '../../store/historyStore';
import { useGraphStore } from '../../store/graphStore';
import { nodeName } from '../../engine/registry';
import { describeHistoryEntry } from '../../a11y/historyPhrase';
import { useOnlineStatus } from '../../hooks/usePWA';
import { HINTS } from '../../hints';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { openSongs } from '../Songs/door';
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
function nameOf(nodeId: string): string | undefined {
    const node = useGraphStore.getState().nodes.get(nodeId);
    return node && nodeName(node);
}

export function Topbar() {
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
    const undoLabel = undoEntry ? `Undo ${describeHistoryEntry(undoEntry, nameOf).name}` : 'Undo';
    const redoLabel = redoEntry ? `Redo ${describeHistoryEntry(redoEntry, nameOf).name}` : 'Redo';
    const isOnline = useOnlineStatus();
    const settingsOpen = useSettingsPanel((state) => state.open);
    /*
     * The sentence that matters most to a performer on a stage with no Wi-Fi —
     * "everything still works" — lived only in a `title`, i.e. on hover, i.e.
     * nowhere on a touch screen and nowhere for anyone not hunting (HA-27). It
     * is IN the chip the first time the chip appears, and after that the player
     * has been told, so it shrinks back to the one word and stops costing width
     * in the status cluster.
     */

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

    return (
        <header className="oj-topbar" onClick={releaseChromeFocus}>
            <div className="oj-topbar__cluster oj-topbar__cluster--left">
                <div className="oj-topbar__home">
                    <Hint {...HINTS.songs}>
                        <button type="button" className="oj-topbar__brand" onClick={openSongs}>OpenJammer</button>
                    </Hint>
                    <SetList />
                </div>
                <Breadcrumbs />
            </div>

            <div className="oj-topbar__cluster oj-topbar__cluster--right">
                <CoreAudioChip />
                {/* The engine in the page keeps its own projects, and says so itself. */}
                <WebProjectBar />
                {!isOnline && (
                    <Chip tone="warning" hint={HINTS.offline}>
                        {offlineFirstTime ? 'Offline — everything still works' : 'Offline'}
                    </Chip>
                )}

                <IconButton
                    className="oj-topbar__near"
                    label="Library"
                    hint={HINTS.library}
                    icon={<IconFolder />}
                    onClick={() => useCoreLibraryPanel.getState().toggle()}
                />
                <span className="oj-topbar__near"><CollabControl /></span>
                <IconButton
                    className="oj-topbar__near"
                    label="Explain"
                    hint={HINTS.explain}
                    icon="?"
                    onClick={() => window.dispatchEvent(new CustomEvent('openjammer:toggle-help'))}
                />
                <BackToNow />
                <span className="oj-topbar__history">
                    <StepsButton />
                    <IconButton
                        label={undoLabel}
                        hint={{ ...HINTS.undo, hint: undoLabel }}
                        icon={<UndoGlyph />}
                        disabled={!canUndo}
                        onClick={() => useHistoryStore.getState().undo()}
                    />
                    <IconButton
                        label={redoLabel}
                        hint={{ ...HINTS.redo, hint: redoLabel }}
                        icon={<RedoGlyph />}
                        disabled={!canRedo}
                        onClick={() => useHistoryStore.getState().redo()}
                    />
                </span>
                <IconButton
                    label="Settings"
                    hint={HINTS.settings}
                    icon={<SettingsGlyph />}
                    aria-expanded={settingsOpen}
                    className={settingsOpen ? 'oj-topbar__settings is-open' : 'oj-topbar__settings'}
                    onClick={() => useSettingsPanel.getState().toggle()}
                />
            </div>
        </header>
    );
}
