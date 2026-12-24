/**
 * HelpPanel — explain mode: what the thing under the pointer does, the
 * shortcuts, and the honest answer to "which keyboard am I on?".
 *
 * Like Ableton Live's Info View, it is one fixed card in the corner: point at
 * any control and its words show here, in the same place every time, so
 * nothing jumps around the patch. While it is open, hover bubbles stay away
 * (they would say the same thing twice); when it is closed, they come back.
 * Point at nothing and it shows the keys. Both read the same entries
 * (`src/hints.ts`, through oj-ui's `Hint`).
 *
 * It starts closed: the `?` in the corner opens it, and the choice is kept.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chip, Hint, IconButton, Kbd, setExplainMode, useHintState, useModalOpen } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { keysNow } from '../../core/coreKeys';
import { inWebCore } from '../../core/coreSwitch';
import { useBindingSet } from '../../keymap/useKeymap';
import { useAudioStore } from '../../store/audioStore';
import { useFollowsDock } from '../Dock/dockMotion';
import './HelpPanel.css';

const HELP_DISMISSED_KEY = 'openjammer:help-dismissed';

/** `true` = the player opened it, `false` = closed it, `null` = never said. */
function readChoice(): boolean | null {
    try {
        const stored = localStorage.getItem(HELP_DISMISSED_KEY);
        if (stored === null) return null;
        return stored !== 'true';
    } catch {
        return null;
    }
}

const SHORTCUTS: { keys: string[]; label: string }[] = [
    { keys: ['Space'], label: 'Play and stop' },
    { keys: ['2–9'], label: 'Switch a keyboard on' },
    { keys: ['Esc'], label: 'Switch it off' },
    { keys: ['Enter'], label: 'Keep what you played' },
    { keys: ['Right click'], label: 'Add a node' },
    { keys: ['E', 'Q'], label: 'Go inside, come out' },
    { keys: ['Drag'], label: 'Box select' },
    { keys: ['Alt', 'Drag'], label: 'Pan the canvas' },
    { keys: ['Scroll'], label: 'Zoom' },
    { keys: ['Tab'], label: 'Timeline' },
    { keys: ['Ctrl+B'], label: 'Library' },
    { keys: ['Del'], label: 'Remove selected' },
    { keys: ['Ctrl+Z'], label: 'Undo' },
    { keys: ['Ctrl+K'], label: 'Ask or find' },
];

export function HelpPanel() {
    const [choice, setChoice] = useState<boolean | null>(readChoice);
    const follow = useFollowsDock<HTMLElement>();
    const currentMode = useAudioStore((s) => s.currentMode);

    const isVisible = choice ?? false;
    const { target } = useHintState();
    // A dialog's scrim would cover the panel, and while it is open no bubble
    // shows: so the panel rises over every dialog and stays the one place to read.
    const overModal = useModalOpen();
    // The general list is folded away: one row opens it.
    const [keysOpen, setKeysOpen] = useState(false);

    // The open panel IS explain mode: the bubbles step aside while it speaks.
    useEffect(() => {
        setExplainMode(isVisible);
        return () => setExplainMode(false);
    }, [isVisible]);

    const write = useCallback((next: boolean) => {
        setChoice(next);
        try {
            if (next) localStorage.removeItem(HELP_DISMISSED_KEY);
            else localStorage.setItem(HELP_DISMISSED_KEY, 'true');
        } catch {
            // Private mode: the panel still works, it just forgets.
        }
    }, []);

    const handleToggle = useCallback(() => write(!isVisible), [isVisible, write]);

    useEffect(() => {
        const handler = () => handleToggle();
        window.addEventListener('openjammer:toggle-help', handler);
        return () => window.removeEventListener('openjammer:toggle-help', handler);
    }, [handleToggle]);

    useBindingSet(useMemo(() => ({
        id: 'help',
        scope: 'global' as const,
        entries: [{ actionId: 'panel.help', run: () => { handleToggle(); return true; } }],
    }), [handleToggle]));

    // Out of sight until it is asked for: the "?" at the top, or its key.
    if (!isVisible) return null;

    // The thing under the pointer, unless it is this panel's own close button.
    // A control that left the page (the "?" that opened this) explains nothing.
    // The page chip in the head is the exception: its words are what it is for.
    const own = (element: HTMLElement) => element.closest('.oj-help') && !element.closest('.oj-help__page');
    const pointed = target && target.element.isConnected && !own(target.element) ? target : null;

    return (
        <aside
            ref={follow}
            className={`oj-help${overModal ? ' is-over-modal' : ''}`}
            aria-label="Explain"
        >
            <header className="oj-help__head">
                <h3 className="oj-help__title">{pointed ? pointed.hint : 'Explain'}</h3>
                {pointed ? (
                    pointed.keys && <Kbd className="oj-help__mode">{keysNow(pointed.keys)}</Kbd>
                ) : currentMode !== 1 && (
                    <span className="oj-help__mode">
                        <Kbd>{currentMode}</Kbd>
                        Keyboard
                    </span>
                )}
                <IconButton label="Close explain" hint={{ hint: 'Close', keys: '?' }} icon="✕" onClick={() => write(false)} />
            </header>

            {/* A hint with nothing more to say is said once, as the title. */}
            {(!pointed || (pointed.explain && pointed.explain !== pointed.hint)) && (
                <p className={`oj-help__explain${pointed ? '' : ' is-idle'}`}>
                    {pointed ? pointed.explain : 'Point at anything.'}
                </p>
            )}

            {/* Something pointed at: only its words. Nothing: the keys, folded. */}
            {!pointed && (
                <>
                    <button
                        type="button"
                        className="oj-help__fold"
                        aria-expanded={keysOpen}
                        aria-controls="oj-help-keys"
                        onClick={() => setKeysOpen((open) => !open)}
                    >
                        Shortcuts
                        <span className="oj-help__fold-mark" aria-hidden="true">{keysOpen ? '−' : '+'}</span>
                    </button>
                    {keysOpen && (
                        <ul id="oj-help-keys" className="oj-help__list" aria-label="Keys">
                            {SHORTCUTS.map((row) => (
                                <li key={row.label}>
                                    <span className="oj-help__keys">
                                        {row.keys.map((key) => (
                                            <Kbd key={key}>{keysNow(key)}</Kbd>
                                        ))}
                                    </span>
                                    <span className="oj-help__label">{row.label}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}

            {/* Last, where the card is anchored: pointing at it changes the card above it, never where it is. */}
            {inWebCore() && (
                <div className="oj-help__foot">
                    <Hint {...HINTS.pageCannot}>
                        <span className="oj-help__page" data-testid="help-page-cannot" tabIndex={0}>
                            <Chip>In a browser</Chip>
                        </span>
                    </Hint>
                </div>
            )}
        </aside>
    );
}
