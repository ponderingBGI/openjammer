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
import type { Step, Version } from '../../steps/recipe';
import type { Told } from '../../steps/tell';
import { versionName } from './branches';
import { when } from './spots';

/** The least room between the card and the window's edge, and how wide it is when it is kept. */
const EDGE = 12;
const WIDTH = 380;

interface LookCardProps {
    keeper: StepKeeper;
    step: Step | null;
    says: Told;
    /** The version it is seen in, and whether that one as a whole is meant: where it is by now. */
    version: Version;
    head: boolean;
    turn: number;
    kept: boolean;
    /** A card or a clip of then that was pressed. */
    picked: string | null;
    /** Where its step is, from the left of the window. */
    left: number;
    onDone: () => void;
}

export function LookCard({ keeper, step, says, version, head, turn, kept, picked, left, onDone }: LookCardProps) {
    const { recipe } = keeper;
    const recording = useArrangementStore((s) => s.isRecording);
    const nodes = useGraphStore((s) => s.nodes);
    const [draft, setDraft] = useState<string | null>(null);
    const other = version.id !== recipe.version;
    const wanted = picked ? [picked] : says.ids;
    /** What of it is not today what it was then. */
    const back = useMemo(() => {
        if (!kept) return null;
        const stands = standings(recipe.now(), recipe.after(says.at, version.id));
        const of = (which: ReadonlyMap<string, string>) => wanted.filter((id) => (which.get(id) ?? 'same') !== 'same');
        const [cards, song] = [of(stands.cards), of(stands.song)];
        const all = [...cards, ...song];
        if (!all.length) return null;
        const gone = all.some((id) => (stands.cards.get(id) ?? stands.song.get(id)) === 'gone');
        const name = all.length > 1 ? 'them' : cards.length && nodes.has(cards[0]!) ? nodeName(nodes.get(cards[0]!)!) : 'it';
        return { cards, song, label: gone ? `Bring ${name} ${version.id === recipe.version ? 'back' : 'here'}` : version.id === recipe.version ? `Set ${name} back to this` : `Set ${name} to this` };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [kept, recipe, says, version.id, picked, turn, nodes]);

    /** Today is seen again first: what is done is done to it. */
    const act = (what: () => Promise<unknown>) => () => { lookAt(null); onDone(); void what(); };
    const keepName = () => {
        if (draft !== null && head && draft.trim() !== (version.name ?? '')) keeper.nameVersion(version.id, draft);
        if (draft !== null && step && draft.trim() !== (step.name ?? '')) keeper.name(step, draft);
        setDraft(null);
    };
    const free = kept && keeper.mine && !recording;
    const width = Math.min(WIDTH, window.innerWidth - 2 * EDGE);
    const x = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, left - width / 2));
    return (
        <div className={`oj-look${kept ? ' is-kept' : ''}`} style={{ left: x, width, '--oj-moment-tip': `${left - x}px` } as CSSProperties} data-testid="moment">
            <time>{when(step?.t ?? recipe.step(version.last)?.t ?? version.begun)}</time>
            {draft !== null ? (
                <Input autoFocus value={draft} maxLength={60} aria-label={head ? 'Name of this version' : 'Name of this moment'} onChange={(event) => setDraft(event.currentTarget.value)} onBlur={keepName} onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') keepName();
                    if (event.key === 'Escape') setDraft(null);
                }} />
            ) : free && (step || head) ? (
                <Hint {...(head ? HINTS.versionName : HINTS.stepName)}><button type="button" className="oj-look__says" onClick={() => setDraft((head ? version.name : step?.name) ?? '')}>{step?.name ?? says.text}</button></Hint>
            ) : <strong className="oj-look__says">{step?.name ?? says.text}</strong>}
            {other && !head && <span className="oj-look__hint">In {versionName(version)}</span>}
            {free ? (
                <div className="oj-look__acts">
                    {back && <Button variant="primary" onClick={act(() => keeper.bring(says.at, { cards: back.cards, song: back.song }, back.label, version.id))}>{back.label}</Button>}
                    {step?.off && !other && <Button onClick={act(() => keeper.turn(step, true))}>Put back</Button>}
                    {head && <Button variant={back ? undefined : 'primary'} onClick={act(() => keeper.switchTo(version.id))}>Switch to {versionName(version)}</Button>}
                    {!head && (other || recipe.at !== says.at) && <Button onClick={act(() => keeper.go(says.at, version.id))}>Work from here</Button>}
                    {head && <Button onClick={() => { keeper.putAway(version.id, !version.away); onDone(); }}>{version.away ? 'Take out again' : 'Put away'}</Button>}
                    <Button variant="link" onClick={onDone}>Back to now</Button>
                </div>
            ) : <span className="oj-look__hint">Press to stay here</span>}
        </div>
    );
}
