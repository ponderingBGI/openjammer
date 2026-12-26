/**
 * The way into the steps of the project, beside undo and redo: one clock,
 * which rolls their line out. While the project stands at an earlier step the
 * way back to now is there in words, whether the line is out or not.
 */

import { useEffect } from 'react';
import { Hint, IconButton } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { usePlayed } from '../../song/played';
import { registerAll } from '../../store/commandRegistry';
import { useSteps } from '../../steps/view';
import { coversCanvas, useUiViewStore } from '../../store/uiViewStore';
import './StepsButton.css';

const ClockGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M2.6 8a5.6 5.6 0 1 0 1.7-4M2.4 2.2v2.6H5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8 5v3.2l2.2 1.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const byName = (id: string, title: string, aka: string[], run: () => void) => ({ id: `app.steps.${id}`, title, group: 'History', aka, targets: ['global' as const], surfaces: ['palette' as const], run });

export function StepsButton() {
    const there = useSteps((s) => s.keeper !== null);
    const some = useSteps((s) => s.turn >= 0 && s.keeper !== null && s.keeper.recipe.steps.some((step) => !step.quiet));
    const played = usePlayed((s) => s.takes.length > 0);
    const covered = useUiViewStore((s) => coversCanvas(s.surface));
    const open = useSteps((s) => s.open) && !covered;
    const { toggle, show } = useSteps.getState();
    useEffect(() => (there && played ? registerAll([byName('played', 'Everything you played', ['takes', 'recordings', 'get back a take', 'what I played', 'what I sang', 'discarded', 'dropped', 'lost take', 'undelete'], show)]) : undefined), [there, played, show]);
    useEffect(() => (there ? registerAll([byName('show', 'History', ['versions', 'steps', 'earlier version', 'go back', 'go back in time', 'restore', 'backup', 'what did I delete'], show)]) : undefined), [there, show]);
    if (!there) return null;
    return <IconButton label="History" hint={HINTS.steps} icon={<ClockGlyph />} disabled={!some && !played} aria-expanded={open} onClick={toggle} />;
}

export function BackToNow() {
    const keeper = useSteps((s) => s.keeper);
    const waits = useSteps((s) => s.turn >= 0 && s.keeper !== null && s.keeper.recipe.at !== null);
    useEffect(() => (waits ? registerAll([byName('now', 'Back to now', ['latest', 'newest version'], () => void keeper?.go(null))]) : undefined), [waits, keeper]);
    if (!waits || !keeper?.mine) return null;
    return (
        <Hint {...HINTS.stepsNow}>
            <button type="button" className="oj-steps-now" onClick={() => void keeper.go(null)}>Back to now</button>
        </Hint>
    );
}
