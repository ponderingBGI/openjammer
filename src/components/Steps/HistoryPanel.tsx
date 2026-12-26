/**
 * The way back in time, beside the canvas: what was done, in words, the latest
 * on top. A press on something and the whole project is as it was then, on the
 * canvas and in the timeline, with the time over it. What was deleted is there
 * again and chosen; one press takes what is chosen along into today, with
 * everything done since as it is.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Input, PanelHeader } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { toPast } from '../../a11y/historyPhrase';
import { nodeName } from '../../engine/registry';
import { usePlayed, type Played } from '../../song/played';
import { emptySelection, useEditingContextStore } from '../../store/editingContextStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import type { StepKeeper } from '../../steps/keeper';
import type { Recipe, Step } from '../../steps/recipe';
import { momentOf } from '../../steps/moment';
import { useSteps } from '../../steps/view';
import { Beside } from '../Beside/Beside';
import { StepGlyph } from './StepGlyph';
import { TakePicture } from './TakePicture';
import { about } from './spots';
import './HistoryPanel.css';

type Row =
    | { is: 'step'; key: string; t: number; step: Step; words: string; gone: string[] }
    | { is: 'take'; key: string; t: number; take: Played; words: string };
type Shown = 'all' | 'deleted' | 'played';

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const DAY = 86_400_000;
/** Steps this near to each other were one thing to the person. */
const TOGETHER_MS = 1500;
function dayOf(t: number, now = Date.now()): string {
    const start = new Date(now).setHours(0, 0, 0, 0);
    if (t >= start) return 'Today';
    if (t >= start - DAY) return 'Yesterday';
    return new Date(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(new Date(t).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}

/** The moment that shows what a step was about: of what it deleted, the one before it went. */
const seenAt = (recipe: Recipe, step: Step): number => (about(step).kind === 'delete' ? (recipe.steps[recipe.place(step.id) - 1]?.id ?? 0) : step.id);

const told = new WeakMap<readonly string[], { words: string; gone: string[] }>();
/** What a step did, as one tells it: "Deleted Reverb", and which cards and clips went with it. */
function tell({ recipe, session: { kinds } }: StepKeeper, step: Step): { words: string; gone: string[] } {
    const had = told.get(step.lines);
    if (had) return had;
    let is = { words: toPast(step.says), gone: [] as string[] };
    if (about(step).kind === 'delete' || /^Delete /.test(step.says)) {
        const [then, after] = [recipe.after(recipe.steps[recipe.place(step.id) - 1]?.id ?? 0), recipe.after(step.id)];
        const moment = momentOf(then, kinds, { width: 400, height: 200 });
        const cards = [...moment.names].filter(([id]) => about(step).ids.has(id) && !after.patch.nodes.has(id));
        const clips = moment.tracks.flatMap((track) => track.clips).filter(({ id }) => !after.song.nodes.has(id));
        const names = [...new Set((cards.length ? cards.map(([, name]) => name) : clips.map(({ name }) => name)))];
        const more = names.length - 2;
        if (names.length) is = { words: `Deleted ${more > 0 ? `${names.slice(0, 2).join(', ')} and ${more} more` : names.join(' and ')}`, gone: [...cards.map(([id]) => id), ...clips.map(({ id }) => id)] };
    }
    told.set(step.lines, is);
    return is;
}

/** What is chosen on the canvas and in the timeline. */
function useChosen() {
    const cards = useGraphStore((s) => s.selectedNodeIds);
    const clips = useEditingContextStore((s) => s.viewports.arrangement.selection.clipIds);
    const nodes = useGraphStore((s) => s.nodes);
    return useMemo(() => {
        const names = [...[...cards].flatMap((id) => (nodes.has(id) ? [nodeName(nodes.get(id)!)] : [])), ...(clips.length ? [clips.length === 1 ? 'the clip' : `${clips.length} clips`] : [])];
        return { cards: [...cards], clips, name: names.length > 2 ? `${names.length} things` : names.join(' and ') };
    }, [cards, clips, nodes]);
}

const choose = (ids: readonly string[]) => {
    const { nodes, selectNodes } = useGraphStore.getState();
    const clips = new Set(useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips.map(({ id }) => id)));
    selectNodes(ids.filter((id) => nodes.has(id)));
    useEditingContextStore.getState().setSelection('arrangement', { ...emptySelection(), clipIds: ids.filter((id) => clips.has(id)) });
};

export function HistoryPanel() {
    const keeper = useSteps((s) => s.keeper)!;
    const turn = useSteps((s) => s.turn);
    const { close } = useSteps.getState();
    const { recipe } = keeper;
    const takes = usePlayed((s) => s.takes);
    const bringTake = usePlayed((s) => s.bring);
    const [shown, setShown] = useState<Shown>('all');
    const [sought, setSought] = useState('');
    const [busy, setBusy] = useState(false);
    const [picked, setPicked] = useState<string | null>(null);
    const list = useRef<HTMLDivElement>(null);

    const rows = useMemo(() => {
        const all: Row[] = [];
        for (const step of recipe.steps) {
            if (step.quiet || (about(step).kind === 'move' && !step.name)) continue;
            const { words, gone } = tell(keeper, step);
            const row: Row = { is: 'step', key: `s${step.id}`, t: step.t, step, words: step.name ?? words, gone };
            const before = all.at(-1);
            // The same knob turned again and again is one thing that was done, and so is what the app does along with it.
            if (before?.is === 'step' && !before.gone.length && !before.step.name && !gone.length && (before.words === row.words || step.t - before.t < TOGETHER_MS)) all.pop();
            all.push(row);
        }
        for (const take of takes) all.push({ is: 'take', key: `t${take.at}${take.on}`, t: take.at, take, words: `Played ${take.name}` });
        return all.sort((a, b) => b.t - a.t);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [recipe, takes, turn]);
    const seen = rows.filter((row) => (shown === 'all' || (shown === 'played' ? row.is === 'take' : row.is === 'step' && row.gone.length > 0)) && row.words.toLowerCase().includes(sought.trim().toLowerCase()));

    // Another page may have written some down since this one last looked.
    useEffect(() => { if (!keeper.mine) void keeper.readAgain(); }, [keeper]);

    const go = async (row: Row) => {
        if (busy) return;
        setPicked(row.key);
        if (row.is === 'take') {
            if (recipe.at !== null) await keeper.go(null);
            if (await bringTake(row.take)) {
                useUiViewStore.getState().setDockOpen(true);
                toast('It is back in its track', { id: 'history', description: 'Press Play to hear it. Escape puts it away again.' });
            } else toast('The sound of this take is gone', { id: 'history' });
            return;
        }
        setBusy(true);
        try {
            if (await keeper.go(seenAt(recipe, row.step))) choose(row.gone);
        } finally {
            setBusy(false);
        }
    };
    const keys = (event: KeyboardEvent) => {
        const way = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!way) return;
        const buttons = [...list.current!.querySelectorAll<HTMLElement>('.oj-past__row')];
        const next = buttons[Math.max(0, Math.min(buttons.length - 1, buttons.indexOf(document.activeElement as HTMLElement) + way))];
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        next.focus();
    };
    let day = '';
    return (
        <Beside label="History" onClose={() => { if (recipe.at !== null) void keeper.go(null); close(); }} className="oj-past">
            <PanelHeader title="History" onClose={() => { if (recipe.at !== null) void keeper.go(null); close(); }} />
            <div className="oj-past__find">
                <Input value={sought} placeholder="Find something you did" aria-label="Find something you did" onChange={(event) => setSought(event.currentTarget.value)} onKeyDown={(event) => event.stopPropagation()} />
                <div className="oj-past__kinds" role="group" aria-label="Show">
                    {([['all', 'All'], ['deleted', 'Deleted'], ['played', 'Played']] as const).map(([id, name]) => (
                        <button key={id} type="button" aria-pressed={shown === id} onClick={() => setShown(id)}>{name}</button>
                    ))}
                </div>
            </div>
            <div ref={list} className="oj-beside__body oj-past__list" onKeyDown={keys}>
                {shown === 'all' && !sought && (
                    <button type="button" className={`oj-past__row${recipe.at === null ? ' is-here' : ''}`} onClick={() => { setPicked(null); void keeper.go(null); }}>
                        <span className="oj-past__sign"><span className="oj-past__now" /></span>
                        <span className="oj-past__words">Now</span>
                    </button>
                )}
                {seen.map((row) => {
                    const next = dayOf(row.t);
                    const heading = next !== day && (day = next);
                    const here = recipe.at !== null && picked === row.key;
                    return (
                        <div key={row.key}>
                            {heading && <h3 className="oj-past__day">{heading}</h3>}
                            <button type="button" className={`oj-past__row${here ? ' is-here' : ''}${row.is === 'step' && row.step.off ? ' is-off' : ''}`} onClick={() => void go(row)}>
                                <span className="oj-past__sign">{row.is === 'step' && about(row.step).kind !== 'move' && <StepGlyph kind={about(row.step).kind as 'add'} />}{row.is === 'take' && <TakePicture take={row.take} width={38} />}</span>
                                <span className="oj-past__words">{row.words}</span>
                                <time>{clock.format(row.t)}</time>
                            </button>
                        </div>
                    );
                })}
                {!seen.length && <p className="oj-past__none">{sought ? 'Nothing you did is called that.' : shown === 'deleted' ? 'Nothing was deleted.' : shown === 'played' ? 'What you play shows up here.' : 'What you do shows up here.'}</p>}
            </div>
        </Beside>
    );
}

/** While the project is seen as it was: when that is, what can be taken along, and the way back. */
export function PastBar() {
    const keeper = useSteps((s) => s.keeper);
    const at = useSteps((s) => (s.turn >= 0 ? (s.keeper?.recipe.at ?? null) : null));
    const { cards, clips, name } = useChosen();
    const [busy, setBusy] = useState(false);
    if (!keeper || at === null || !keeper.mine) return null;
    const { recipe } = keeper;
    const t = recipe.step(at)?.t ?? recipe.steps[0]?.t ?? 0;
    const chosen = [...cards, ...clips];
    const take = async () => {
        setBusy(true);
        try {
            await keeper.go(null);
            const came = await keeper.bring(at, { cards, song: clips }, `Bring back ${name}`);
            choose(chosen);
            toast(came ? `Brought ${name} back` : `${name} is there already, as it was`, { id: 'history' });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="oj-pastbar" role="status">
            <div className="oj-pastbar__when">
                <strong>{dayOf(t)}, {clock.format(t)}</strong>
                <span>{chosen.length ? 'Your song now is safe' : 'Choose something to take it along'}</span>
            </div>
            {chosen.length > 0 && <Button variant="primary" disabled={busy} onClick={() => void take()}>Bring {name} back</Button>}
            <Button disabled={busy} onClick={() => void keeper.go(null)}>Back to now</Button>
        </div>
    );
}
