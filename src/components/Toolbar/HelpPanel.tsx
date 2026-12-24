/**
 * HelpPanel — explain mode: what the thing under the pointer does, the
 * shortcuts, and the honest answer to "which keyboard am I on?".
 *
 * Point at a thing and a hand plays what can be done with it, on that thing
 * (`Show/GhostHand.tsx`). Like Ableton Live's Info View, one fixed card in the
 * corner has the few words to it, in the same place every time. While it is
 * open, hover bubbles stay away (they would say the same thing twice); when it
 * is closed, they come back. Both read the same entries (`src/hints.ts`,
 * through oj-ui's `Hint`).
 *
 * It starts closed: the `?` in the corner opens it, and the choice is kept.
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Chip, Hint, IconButton, Kbd, setExplainMode, useHintState, type HintEntry } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { keysNow } from '../../core/coreKeys';
import { inWebCore } from '../../core/coreSwitch';
import { useBindingSet } from '../../keymap/useKeymap';
import { useAudioStore } from '../../store/audioStore';
import { useFollowsDock } from '../Dock/dockMotion';
import { useSettingsPanel } from '../Settings/settingsOpen';
import type { Shown } from '../Show/shown';
import './HelpPanel.css';

const GhostHand = lazy(() => import('../Show/GhostHand').then((m) => ({ default: m.GhostHand })));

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

export function HelpPanel() {
    const [choice, setChoice] = useState<boolean | null>(readChoice);
    const follow = useFollowsDock<HTMLElement>();
    const currentMode = useAudioStore((s) => s.currentMode);

    const isVisible = choice ?? false;
    const { target } = useHintState();
    // What the hand shows right now: its name, where the control has no words of its own.
    const [shown, setShown] = useState<Shown | null>(null);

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
    const pointed: HintEntry | null = target && target.element.isConnected && !own(target.element) ? target : shown && { ...HINTS[shown.says], keys: shown.key?.cap };

    return (<>
        <Suspense fallback={null}><GhostHand onShow={setShown} /></Suspense>
        <aside
            ref={follow}
            className="oj-help"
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

            {!pointed && (
                <button type="button" className="oj-help__shortcuts" onClick={() => useSettingsPanel.getState().show('keybindings')}>
                    Shortcuts
                </button>
            )}

            {/* Last, where the card is anchored: pointing at it changes the card above it, never where it is. */}
            {inWebCore() && (!pointed || target?.element.closest('.oj-help__page')) && (
                <div className="oj-help__foot">
                    <Hint {...HINTS.pageCannot}>
                        <span className="oj-help__page" data-testid="help-page-cannot" tabIndex={0}>
                            <Chip>In a browser</Chip>
                        </span>
                    </Hint>
                </div>
            )}
        </aside>
    </>);
}
