/**
 * A moment of the project under its step: a small picture of the canvas and
 * the song as they were. What is there today as it was then is faint; what is
 * gone or different today is in ink, and a press brings it into today with
 * everything else left as it is.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Hint, Input, ParamRow } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { kindParams } from '../../core/projection';
import { formatNumber, parseConst, splitRef } from '../../core/protocol';
import { dialAt, placeOnDial } from '../../song/automation';
import { displayName, formatParam } from '../params/paramModel';
import { useArrangementStore } from '../../store/arrangementStore';
import { standings, type Standing } from '../../steps/bring';
import type { StepKeeper } from '../../steps/keeper';
import { cablesOf, momentOf } from '../../steps/moment';
import type { Step } from '../../steps/recipe';
import { when, type Spot } from './spots';

const KEPT = { width: 420, height: 210 };
const LOOKED = { width: 260, height: 130 };
/** The least room between the card and the window's edge. */
const EDGE = 12;
/** A song with many tracks is drawn finer, not taller. */
const SONG = 72;

interface MomentCardProps {
    keeper: StepKeeper;
    spot: Spot;
    turn: number;
    /** Pressed, not only looked at: things can be taken from it, and the step changed. */
    kept: boolean;
    /** The project stands here. */
    here: boolean;
    /** Where its step is, from the left of the window. */
    left: number;
    onStep: (id: number) => void;
}

export function MomentCard({ keeper, spot, turn, kept, here, left, onStep }: MomentCardProps) {
    const { recipe, session: { kinds } } = keeper;
    const { step } = spot;
    const recording = useArrangementStore((s) => s.isRecording);
    const size = useMemo(() => {
        const { width, height } = kept ? KEPT : LOOKED;
        return { width: Math.min(width, window.innerWidth - 4 * EDGE), height };
    }, [kept]);
    /** What was deleted is seen in the moment before it went. */
    const at = step && spot.about.kind === 'delete' ? (recipe.steps[recipe.place(step.id) - 1]?.id ?? 0) : spot.id;
    const { moment, stands, cables } = useMemo(() => {
        const [then, now] = [recipe.after(at), recipe.now()];
        const moment = momentOf(then, kinds, size);
        const today = new Set([...cablesOf(now, kinds).values()].map(({ from, to }) => `${from} ${to}`));
        return { moment, stands: standings(now, then), cables: new Map([...moment.cables].map(([id, { from, to }]) => [id, today.has(`${from} ${to}`)])) };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [recipe, kinds, at, size, turn]);

    const free = kept && keeper.mine && !recording;
    /** Whether something the step was about is not there today. */
    const gone = [...stands.cards, ...stands.song].some(([id, stand]) => stand === 'gone' && spot.about.ids.has(id));
    const touched = (id: string) => spot.about.ids.has(id);
    const mine = (id: string, stand: Standing | undefined) => `${stand === 'same' ? 'is-same' : stand === 'gone' ? 'is-gone' : 'is-other'}${touched(id) ? ' is-touched' : ''}`;
    /** A press on something takes it into today; what is there already has nothing to take. */
    const take = (name: string, stand: Standing | undefined, wanted: Parameters<StepKeeper['bring']>[1]) => {
        const label = stand === 'gone' ? `Bring back ${name}` : `Set ${name} back`;
        return { label, disabled: !free || stand === 'same', onClick: () => void keeper.bring(at, wanted, label) };
    };

    const width = size.width + 2 * EDGE;
    const x = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, left - width / 2));
    const lane = Math.max(4, Math.min(12, SONG / Math.max(1, moment.tracks.length) - 2));
    const { canvas } = moment;

    return (
        <div className={`oj-moment${kept ? ' is-kept' : ''}`} style={{ left: x, width, '--oj-moment-tip': `${left - x}px` } as CSSProperties} data-testid="moment">
            <Title key={spot.id} keeper={keeper} step={step} kept={kept} />
            <div className="oj-moment__canvas" style={{ width: size.width, height: moment.height }}>
                {canvas && (
                    <svg width={size.width} height={moment.height} viewBox={`0 0 ${size.width} ${moment.height}`}>
                        {canvas.cables.map((cable) => {
                            const same = cables.get(cable.id) !== false;
                            const { from, to } = moment.cables.get(cable.id)!;
                            const ends = [from, to].map((ref) => splitRef(ref)[0]);
                            // A cable of a card that is gone comes with the card.
                            const own = free && !same && ends.every((end) => stands.cards.get(end) !== 'gone');
                            const back = () => void keeper.bring(at, { cables: [cable.id] }, 'Bring back cable');
                            return (
                                <g key={cable.id} className={`oj-moment__cable ${same ? 'is-same' : 'is-gone'}${own ? ' is-free' : ''}`}>
                                    <path d={cable.path} />
                                    {own && (
                                        <Hint hint="Bring back this cable">
                                            <path className="oj-moment__reach" d={cable.path} role="button" tabIndex={0} aria-label="Bring back this cable" onClick={back} onKeyDown={(event) => {
                                                if (event.key !== 'Enter' && event.key !== ' ') return;
                                                event.preventDefault();
                                                back();
                                            }} />
                                        </Hint>
                                    )}
                                </g>
                            );
                        })}
                    </svg>
                )}
                {canvas?.cards.map((card) => {
                    const stand = stands.cards.get(card.id);
                    const name = moment.names.get(card.id) ?? card.id;
                    const { label, ...press } = take(name, stand, { cards: [card.id] });
                    return (
                        <Hint key={card.id} hint={press.disabled ? name : label}>
                            <button
                                type="button"
                                className={`oj-moment__card ${mine(card.id, stand)}`}
                                style={{ left: card.x, top: card.y, width: card.width, height: card.height }}
                                aria-label={press.disabled ? name : label}
                                {...press}
                            >
                                {card.width > 26 && card.height > 10 && <span>{name}</span>}
                            </button>
                        </Hint>
                    );
                })}
            </div>
            {moment.tracks.length > 0 && (
                <div className="oj-moment__song">
                    {moment.tracks.map((track) => {
                        const stand = stands.song.get(track.id);
                        const { label, ...press } = take(track.name, stand, { song: [track.id] });
                        return (
                            <div key={track.id} className="oj-moment__track" style={{ height: lane }}>
                                {stand !== 'same' && free && (
                                    <Hint hint={label}><button type="button" className={`oj-moment__head ${mine(track.id, stand)}`} aria-label={label} {...press} /></Hint>
                                )}
                                {track.clips.map((clip) => {
                                    const stand = stands.song.get(clip.id);
                                    const { label, ...press } = take(clip.name, stand, { song: [clip.id] });
                                    return (
                                        <Hint key={clip.id} hint={press.disabled ? clip.name : label}>
                                            <button type="button" className={`oj-moment__clip ${mine(clip.id, stand)}`} style={{ left: `${clip.from * 100}%`, width: `${(clip.to - clip.from) * 100}%` }} aria-label={press.disabled ? clip.name : label} {...press} />
                                        </Hint>
                                    );
                                })}
                            </div>
                        );
                    })}
                </div>
            )}
            {free && step && !step.off && <Values keeper={keeper} step={step} turn={turn} onStep={onStep} />}
            {free && (
                <div className="oj-moment__acts">
                    {!(at === spot.id ? here : recipe.at === at) && <Button variant="primary" onClick={() => void keeper.go(at)}>Go here</Button>}
                    {step && !(spot.about.kind === 'delete' && !step.off && !gone) && (step.off || recipe.rests(step.id)
                        ? step.off && <Button hint={HINTS.stepBack} onClick={() => void keeper.turn(step, true)}>Put back</Button>
                        : <Button hint={HINTS.stepOut} onClick={() => void keeper.turn(step, false)}>{spot.about.kind === 'delete' ? 'Bring it back' : 'Take out'}</Button>)}
                </div>
            )}
        </div>
    );
}

/** What was done and when, or the name a person gave the moment: a press names it. */
function Title({ keeper, step, kept }: { keeper: StepKeeper; step: Step | null; kept: boolean }) {
    const [draft, setDraft] = useState<string | null>(null);
    const says = step?.says ?? keeper.recipe.startName ?? 'The start';
    const time = step ? when(step.t) : null;
    const keep = () => {
        if (draft !== null && step && draft.trim() !== (step.name ?? '')) keeper.name(step, draft);
        setDraft(null);
    };
    return (
        <header className="oj-moment__title">
            {draft !== null ? (
                <Input
                    autoFocus
                    value={draft}
                    maxLength={60}
                    aria-label="Name of this moment"
                    onChange={(event) => setDraft(event.currentTarget.value)}
                    onBlur={keep}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === 'Enter') keep();
                        if (event.key === 'Escape') setDraft(null);
                    }}
                />
            ) : kept && step && keeper.mine ? (
                <Hint {...HINTS.stepName}><button type="button" onClick={() => setDraft(step.name ?? '')}>{step.name ?? says}</button></Hint>
            ) : <span>{step?.name ?? says}</span>}
            {time && <time>{time}</time>}
        </header>
    );
}

/** The values a step set, to set otherwise: every later step stays as it is. */
function Values({ keeper, step, turn, onStep }: { keeper: StepKeeper; step: Step; turn: number; onStep: (id: number) => void }) {
    const { recipe, session: { kinds } } = keeper;
    const values = useMemo(() => {
        const after = recipe.after(step.id);
        return step.lines.flatMap((line, at) => {
            const [, head = '', ref, text] = /^((?:inside \S+ )?)set (\S+) (\S+)$/.exec(line) ?? [];
            if (!ref || !text) return [];
            const [id, port] = splitRef(ref);
            const inside = /^inside (\S+) /.exec(head)?.[1];
            const node = (inside ? after.insides.get(inside)?.patch : after.patch)?.nodes.get(id);
            const kind = node && kinds.get(node.kind);
            const param = kind && kindParams(kind).find(({ name }) => name === port);
            const value = param && !param.open ? numberOf(text) : null;
            return param && value !== null ? [{ at, says: `${head}set ${ref} `, value, param }] : [];
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [recipe, kinds, step, turn]);
    if (!values.length || values.length > 3) return null;
    return (
        <div className="oj-moment__values">
            {values.map(({ at, says, value, param }) => {
                const again = recipe.saidAgain(step.id, step.lines[at]!);
                return (
                    <div key={`${step.id}:${at}`}>
                        <Dial param={param} value={value} onKeep={(to) => keeper.edit(step, at, says + formatNumber(to))} />
                        {again && <Button variant="link" className="oj-moment__again" onClick={() => onStep(again.id)}>Changed again later</Button>}
                    </div>
                );
            })}
        </div>
    );
}

/** One of them. It is kept when the hand lets go, once a key has rested, and when the moment goes away before that. */
function Dial({ param, value, onKeep }: { param: ReturnType<typeof kindParams>[number]; value: number; onKeep: (value: number) => Promise<unknown> }) {
    const [held, setHeld] = useState<number | null>(null);
    /** What was turned to and is not kept yet, for a hand that lets go before it is drawn. */
    const latest = useRef<number | null>(null);
    const holding = useRef(false);
    const later = useRef<ReturnType<typeof setTimeout> | null>(null);
    const keeps = useRef(onKeep);
    useLayoutEffect(() => { keeps.current = onKeep; });
    // The same ones for as long as it is there: the row ends a gesture whose way to end it changes.
    const keep = useCallback(() => {
        if (later.current) clearTimeout(later.current);
        later.current = null;
        const to = latest.current;
        latest.current = null;
        if (to !== null) void keeps.current(to).then(() => setHeld((now) => (now === to ? null : now)));
    }, []);
    const start = useCallback(() => { holding.current = true; }, []);
    const end = useCallback(() => {
        holding.current = false;
        keep();
    }, [keep]);
    useEffect(() => keep, [keep]);
    const shown = held ?? value;
    return (
        <ParamRow
            label={displayName(param)}
            value={placeOnDial(param, shown)}
            valueText={formatParam(param, shown)}
            min={0}
            max={1}
            step={0.001}
            onChange={(place) => {
                const turned = dialAt(param, place);
                const to = param.step ? Math.round(turned / param.step) * param.step : turned;
                latest.current = to;
                setHeld(to);
                if (later.current) clearTimeout(later.current);
                // By key there is no letting go: it is kept once the hand rests.
                later.current = holding.current ? null : setTimeout(keep, 300);
            }}
            onGestureStart={start}
            onGestureEnd={end}
        />
    );
}

function numberOf(text: string): number | null {
    try {
        const value = parseConst(text);
        return value.type === 'number' ? value.value : null;
    } catch {
        return null;
    }
}
