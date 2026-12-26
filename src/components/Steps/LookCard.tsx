/**
 * What was done at a step and when, under it, while the project is seen as it
 * was then. Kept by a press, it has the only buttons that change anything.
 */

import { useMemo, useState, type CSSProperties } from 'react';
import { Button, Hint, Input } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { nodeName } from '../../engine/registry';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { standings } from '../../steps/bring';
import type { StepKeeper } from '../../steps/keeper';
import { lookAt } from '../../steps/look';
import type { Step } from '../../steps/recipe';
import type { Told } from '../../steps/tell';
import { when } from './spots';

/** The least room between the card and the window's edge, and how wide it is when it is kept. */
const EDGE = 12;
const WIDTH = 380;

interface LookCardProps {
    keeper: StepKeeper;
    step: Step | null;
    says: Told;
    turn: number;
    kept: boolean;
    /** A card or a clip of then that was pressed. */
    picked: string | null;
    /** Where its step is, from the left of the window. */
    left: number;
    onDone: () => void;
}

export function LookCard({ keeper, step, says, turn, kept, picked, left, onDone }: LookCardProps) {
    const { recipe } = keeper;
    const recording = useArrangementStore((s) => s.isRecording);
    const nodes = useGraphStore((s) => s.nodes);
    const [draft, setDraft] = useState<string | null>(null);
    const wanted = picked ? [picked] : says.ids;
    /** What of it is not today what it was then. */
    const back = useMemo(() => {
        if (!kept) return null;
        const stands = standings(recipe.now(), recipe.after(says.at));
        const of = (which: ReadonlyMap<string, string>) => wanted.filter((id) => (which.get(id) ?? 'same') !== 'same');
        const [cards, song] = [of(stands.cards), of(stands.song)];
        const all = [...cards, ...song];
        if (!all.length) return null;
        const gone = all.some((id) => (stands.cards.get(id) ?? stands.song.get(id)) === 'gone');
        const name = all.length > 1 ? 'them' : cards.length ? nodeName(nodes.get(cards[0]!)!) : 'it';
        return { cards, song, label: gone ? `Bring ${name} back` : `Set ${name} back to this` };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [kept, recipe, says, picked, turn, nodes]);

    /** Today is seen again first: what is done is done to it. */
    const act = (what: () => Promise<unknown>) => () => { lookAt(null); onDone(); void what(); };
    const keepName = () => {
        if (draft !== null && step && draft.trim() !== (step.name ?? '')) keeper.name(step, draft);
        setDraft(null);
    };
    const free = kept && keeper.mine && !recording;
    const x = Math.max(EDGE, Math.min(window.innerWidth - WIDTH - EDGE, left - WIDTH / 2));
    return (
        <div className={`oj-look${kept ? ' is-kept' : ''}`} style={{ left: x, width: WIDTH, '--oj-moment-tip': `${left - x}px` } as CSSProperties} data-testid="moment">
            {step && <time>{when(step.t)}</time>}
            {draft !== null ? (
                <Input autoFocus value={draft} maxLength={60} aria-label="Name of this moment" onChange={(event) => setDraft(event.currentTarget.value)} onBlur={keepName} onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') keepName();
                    if (event.key === 'Escape') setDraft(null);
                }} />
            ) : free && step ? (
                <Hint {...HINTS.stepName}><button type="button" className="oj-look__says" onClick={() => setDraft(step.name ?? '')}>{step.name ?? says.text}</button></Hint>
            ) : <strong className="oj-look__says">{step?.name ?? says.text}</strong>}
            {free ? (
                <div className="oj-look__acts">
                    {back && <Button variant="primary" onClick={act(() => keeper.bring(says.at, { cards: back.cards, song: back.song }, back.label))}>{back.label}</Button>}
                    {recipe.at !== says.at && <Button onClick={act(() => keeper.go(says.at))}>Work from here</Button>}
                    <Button variant="link" onClick={onDone}>Back to now</Button>
                </div>
            ) : <span className="oj-look__hint">Press to stay here</span>}
        </div>
    );
}
