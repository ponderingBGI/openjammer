/**
 * The card of `audio.looper`: the loop is a ring, its layers lie round each
 * other as in a tree, and the button in the middle is the one pedal of a loop
 * station: whatever comes next, it does (`press`, `kinds/audio.looper`). Red, it
 * records; else it plays on. Nothing here changes place while it is played.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { IconBin, IconButton, IconMute, IconSpeaker, IconUndo, Hint } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { splitStoreId } from '../../../core/coreGroups';
import { useCoreRuntime } from '../../../core/coreRuntime';
import type { CoreValueHub } from '../../../core/coreValues';
import { LOOPER_LAYERS, LOOPER_STATES, looperMute } from '../../../core/liveFaces';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { useCoreValue } from '../../../core/useCoreValue';
import { HINTS } from '../../../hints';
import { everyFrame } from '../../../motion/spring';
import { useGraphStore } from '../../../store/graphStore';
import { bandPath, LoopMemory, type LooperNow } from './loopMemory';
import './LoopRing.css';

const EMPTY = 0;
const WAITING = 1;
const FIRST_TAKE = 2;
const PLAYING = 3;
const LAYER = 4;

/** The room for the layers: from the button's edge to the rim. */
const INNER = 46;
const RIM = 98;
/** With fewer layers than this a ring is no wider. */
const FEWEST = 3;
/** How long Clear is held, in milliseconds: it takes everything away. `LoopRing.css` fills it in as long. */
const HOLD = 500;

/** What was seen of each looper: opening a card or going inside a node loses none of it. */
const seen = new WeakMap<CoreValueHub, Map<string, LoopMemory>>();
function memoryOf(hub: CoreValueHub | null, node: string): LoopMemory {
    if (!hub) return new LoopMemory();
    let all = seen.get(hub);
    if (!all) seen.set(hub, (all = new Map()));
    let memory = all.get(node);
    if (!memory) all.set(node, (memory = new LoopMemory()));
    return memory;
}

/** Quiet is seen too: the ear hears level by its ratio. */
const loud = (said: string | undefined) => Math.min(1, Math.max(0, Number.parseFloat(said ?? '0') || 0) ** 0.45);

export function LoopRing({ node }: { node: GraphNode }) {
    const hub = useCoreRuntime((state) => state.hub);
    const session = useCoreRuntime((state) => state.binding?.session);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const state = Math.round(Number(useCoreValue(`${node.id}.state`) ?? 0));
    const layers = Math.min(LOOPER_LAYERS, Math.max(0, Math.round(Number(useCoreValue(`${node.id}.layers`) ?? 0))));
    const [problem, setProblem] = useState('');

    const memory = useMemo(() => memoryOf(hub, node.id), [hub, node.id]);
    const [version, setVersion] = useState(memory.version);
    const takeRef = useRef<SVGPathElement>(null);
    const handRef = useRef<SVGGElement>(null);
    const recording = state === FIRST_TAKE || state === LAYER;
    const muted = (n: number) => Number(data[looperMute(n)] ?? 0) >= 0.5;
    // A number that is muted before its layer is there: the next take comes in unheard.
    const waitingMute = !recording && layers < LOOPER_LAYERS && layers > 0 && (muted(layers + 1) || looperMute(layers + 1) in from);
    const rings = Math.max(FEWEST, layers + (recording || waitingMute ? 1 : 0));
    const wide = (RIM - INNER) / rings;
    const radiusOf = (n: number) => INNER + wide * (n - 0.5);
    const takeRadius = radiusOf(Math.min(LOOPER_LAYERS, layers + 1));

    // What moves with the sound is written straight to the page.
    const sound = from.audio;
    useEffect(() => {
        if (!hub) return;
        const { holder } = splitStoreId(node.id);
        const refs = ['state', 'layers', 'position', 'loop'].map((port) => `${node.id}.${port}`);
        const level = sound && (holder === null ? sound : `${holder}/${sound}`);
        let said = { position: 0, at: performance.now() };
        const read = (): LooperNow => {
            const [state, layers, position, seconds] = refs.map((ref) => Number(hub.get(ref) ?? 0));
            return { state: state!, layers: layers!, position: position!, seconds: seconds! };
        };
        const look = () => {
            const now = read();
            if (now.position !== said.position) said = { position: now.position, at: performance.now() };
            memory.see(now, level ? loud(hub.get(level)) : 0);
            setVersion(memory.version);
            takeRef.current?.setAttribute('d', memory.take ? bandPath(memory.take, takeRadius, wide * 0.46) : '');
        };
        const offs = [...refs, ...(level ? [level] : [])].map((ref) => hub.subscribe(ref, look));
        look();
        const rolling = state === PLAYING || state === LAYER;
        const turn = () => {
            const { seconds } = read();
            const on = rolling && seconds > 0 ? (performance.now() - said.at) / 1000 / seconds : 0;
            handRef.current?.setAttribute('transform', `rotate(${(((said.position + Math.min(on, 0.5)) % 1) * 360).toFixed(2)})`);
        };
        turn();
        const stop = rolling ? everyFrame(() => { turn(); return false; }) : undefined;
        return () => { stop?.(); for (const off of offs) off(); };
    }, [hub, node.id, sound, memory, state, takeRadius, wide]);

    const fire = useCallback(async (...ports: string[]) => {
        setProblem('');
        for (const port of ports) {
            const answer = await session?.fire(`${node.id}.${port}`);
            if (answer && !answer.ok && !answer.gone) setProblem(answer.reasons.join('; '));
        }
    }, [session, node.id]);

    // Mutes of its own; one that a wire sets is the wire's.
    const own = Array.from({ length: layers }, (_, i) => i + 1).filter((n) => !(looperMute(n) in from));
    const silent = own.length > 0 && own.every(muted);
    const next = state === EMPTY ? HINTS.loopRecord : state === WAITING ? HINTS.loopWaiting : state === FIRST_TAKE ? HINTS.loopClose : state === PLAYING ? HINTS.loopLayer : state === LAYER ? HINTS.loopKeep : HINTS.loopPlay;
    const records = state === EMPTY || state === WAITING || (state === PLAYING && layers < LOOPER_LAYERS);
    const holds = state === PLAYING || recording;

    // A button that is pressed with the keyboard keeps its keys: they are not the canvas's.
    const keepKeys = (event: KeyboardEvent) => {
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    };
    return <div className="loop-ring" data-core-live-panel="audio.looper" data-looper-state={state} onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepKeys} onKeyUp={keepKeys}>
        <div className="loop-ring__round">
            <svg viewBox="-100 -100 200 200" className="loop-ring__rings" role="group" aria-label={`${node.id} layers`}>
                <circle className="loop-ring__bed" r={(INNER + RIM) / 2} strokeWidth={RIM - INNER} />
                <path className="loop-ring__start" d={`M0 ${-INNER}V${-RIM}`} />
                {Array.from({ length: layers }, (_, i) => <Ring key={i + 1} node={node.id} n={i + 1} radius={radiusOf(i + 1)} wide={wide} path={bandPath(memory.layers[i] ?? null, radiusOf(i + 1), wide * 0.46)} set={muted(i + 1)} from={from[looperMute(i + 1)]} version={version} />)}
                {waitingMute && <circle className="loop-ring__next" r={takeRadius} />}
                {state === WAITING && <circle className="loop-ring__awaits" r={(INNER + RIM) / 2} strokeWidth={RIM - INNER} />}
                <path ref={takeRef} className="loop-ring__take" fillRule="evenodd" />
                <g ref={handRef} className="loop-ring__hand"><path d={`M0 ${-INNER}V${-RIM}`} /></g>
            </svg>
            <Hint {...next}>
                <button
                    type="button"
                    className={`loop-ring__press${records ? ' loop-ring__press--records' : ''}`}
                    aria-label={`${node.id}: ${next.hint}`}
                    data-looper-press=""
                    {...atOnce(() => void fire('press'))}
                >
                    {records ? <RecordGlyph more={state === PLAYING} /> : <PlayGlyph />}
                </button>
            </Hint>
        </div>
        <div className="loop-ring__side">
            <IconButton
                variant="node"
                label={`${node.id}: ${holds ? HINTS.loopStop.hint : HINTS.loopPlay.hint}`}
                hint={holds ? HINTS.loopStop : HINTS.loopPlay}
                disabled={state === EMPTY || state === WAITING}
                icon={holds ? <StopGlyph /> : <PlayGlyph small />}
                // A take that records is kept by the first stop and stopped by the second.
                {...atOnce(() => void (holds ? fire(...(recording ? ['stop', 'stop'] : ['stop'])) : fire('play')))}
            />
            <IconButton
                variant="node"
                label={`${node.id}: ${silent ? HINTS.loopHeard.hint : HINTS.loopSilent.hint}`}
                hint={silent ? HINTS.loopHeard : HINTS.loopSilent}
                aria-pressed={silent}
                disabled={!own.length}
                icon={silent ? <IconMute size={16} /> : <IconSpeaker size={16} />}
                // One edit for every layer, so one undo puts them all back.
                onClick={() => updateNodeData<NodeData>(node.id, Object.fromEntries(own.map((n) => [looperMute(n), silent ? 0 : 1])))}
            />
            <IconButton variant="node" label={`${node.id}: ${HINTS.loopUndo.hint}`} hint={HINTS.loopUndo} disabled={state === EMPTY} icon={<IconUndo size={16} />} {...atOnce(() => void fire('undo'))} />
            <HoldToClear node={node.id} disabled={state === EMPTY} clear={() => void fire('clear')} />
        </div>
        <span className="loop-ring__says" role="status">{LOOPER_STATES[state]}</span>
        {problem && <p className="loop-ring__problem" role="alert">{problem}</p>}
    </div>;
}

/** One layer. Pressed, it is silent or heard again. */
function Ring({ node, n, radius, wide, path, set, from }: { node: string; n: number; radius: number; wide: number; path: string; set: boolean; from: string | undefined; version: number }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const brought = useCoreValue(from ?? null);
    const muted = from ? Number(brought ?? 0) >= 0.5 : set;
    const toggle = () => { if (!from) updateNodeData<NodeData>(node, { [looperMute(n)]: muted ? 0 : 1 }); };
    return <g
        className={`loop-ring__layer${muted ? ' is-muted' : ''}${from ? ' is-wired' : ''}`}
        data-looper-layer={n}
        role="button"
        tabIndex={0}
        aria-pressed={muted}
        aria-disabled={Boolean(from)}
        aria-label={`Layer ${n}${muted ? ', muted' : ''}${from ? `, by ${from}` : ''}`}
        onClick={toggle}
        onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggle();
        }}
    >
        <circle className="loop-ring__reach" r={radius} strokeWidth={wide} />
        <path d={path} fillRule="evenodd" />
    </g>;
}

/**
 * Done as the finger comes down, not as it lifts: a loop is closed on the beat.
 * What presses it without a pointer (a key, a screen reader) clicks.
 */
function atOnce(run: () => void) {
    return {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
            if (event.button !== 0) return;
            run();
        },
        onClick: (event: MouseEvent<HTMLButtonElement>) => {
            if (event.detail === 0) run();
            // The keys stay with the music.
            else event.currentTarget.blur();
        },
    };
}

/** Clear takes every layer away and nothing brings them back, so it is held, and fills up meanwhile. */
function HoldToClear({ node, disabled, clear }: { node: string; disabled: boolean; clear: () => void }) {
    const [held, setHeld] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const let_go = () => {
        clearTimeout(timer.current);
        setHeld(false);
    };
    const hold = () => {
        clearTimeout(timer.current);
        setHeld(true);
        timer.current = setTimeout(() => {
            setHeld(false);
            clear();
        }, HOLD);
    };
    useEffect(() => () => clearTimeout(timer.current), []);
    const isPress = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter';
    return <IconButton
        variant="node"
        className={`loop-ring__clear${held ? ' is-held' : ''}`}
        label={`${node}: ${HINTS.loopClear.hint}`}
        hint={HINTS.loopClear}
        disabled={disabled}
        icon={<IconBin size={16} />}
        onPointerDown={(event) => { if (event.button === 0) hold(); }}
        onPointerUp={let_go}
        onPointerLeave={let_go}
        onPointerCancel={let_go}
        onBlur={let_go}
        onKeyDown={(event) => {
            if (!isPress(event)) return;
            event.preventDefault();
            if (!event.repeat) hold();
        }}
        onKeyUp={(event) => {
            if (!isPress(event)) return;
            event.preventDefault();
            let_go();
        }}
        // Only a screen reader clicks without a pointer or a key.
        onClick={(event) => { if (event.detail === 0) clear(); else event.currentTarget.blur(); }}
    />;
}

const PlayGlyph = ({ small = false }: { small?: boolean }) => <svg viewBox="0 0 16 16" width={small ? 14 : 30} height={small ? 14 : 30} aria-hidden="true" focusable="false">
    <path d="M4 2.4 13.2 8 4 13.6Z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
</svg>;

const StopGlyph = () => <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true" focusable="false"><rect x="1.5" y="1.5" width="11" height="11" rx="2" fill="currentColor" /></svg>;

/** Record; with a layer on top of what plays, one more. */
const RecordGlyph = ({ more }: { more: boolean }) => more
    ? <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" focusable="false"><path d="M12 4.5v15M4.5 12h15" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>
    : <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="3" /></svg>;
