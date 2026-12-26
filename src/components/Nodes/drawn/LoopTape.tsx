/**
 * The card of `audio.looper`: how long a loop is, large; under it the tape,
 * with a row for each layer drawn as loud as it was played and the take being
 * recorded in red; and under that Record, and one button that plays and stops.
 * One line goes over every row where the loop is. Nothing here changes place
 * while it is played, and nothing asks first: Ctrl+Z brings a layer back
 * (`core/looperTakes.ts`).
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { Hint, IconButton, IconClose, IconMute, Input } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { LOOPER_KIND } from '../../../core/coreLoopers';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { SightContext, whileSeen } from '../../../core/inSight';
import { soundLetGo } from '../../../core/coreSamples';
import { LOOPER_LAYERS, LOOPER_STATES, looperLayer, looperMute } from '../../../core/kindPorts';
import { loadLayer } from '../../../core/looperFiles';
import { barsPath, layersIn, LoopMemory, LOOPING, PARTS, spanOf } from '../../../core/loopMemory';
import { looperNow, looperSeen } from '../../../core/looperTakes';
import { BLOB_DRAG_TYPE, CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { pressCard } from '../../../core/takePress';
import { useCoreValue } from '../../../core/useCoreValue';
import { HINTS } from '../../../hints';
import { carriesFiles } from '../../../utils/droppedFiles';
import { useScrollCapture } from '../../../hooks/useScrollCapture';
import { everyLiveInCard } from '../../../motion/live';
import { useGraphStore } from '../../../store/graphStore';
import { TakesPad } from '../TakesPad';
import { atOnce, useGestureBracket } from '../nodeControls';
import { useSocket } from '../sockets';
import { useDialled } from '../useDialled';
import './LoopTape.css';

/** The longest loop that has a length of its own; above it a loop is as long as it is played. */
const LONGEST = 60;
/** How far a hand goes for a second, in pixels. */
const SECOND = 6;
/** How long the wheel rests before its turn is one step of undo, in milliseconds. */
const SETTLED = 400;

/** Seconds as they are read: `10`, `7.4`. */
const secondsText = (seconds: number) => String(Number(seconds.toFixed(1)));

export function LoopTape({ node }: { node: GraphNode }) {
    const hub = useCoreRuntime((state) => state.hub);
    const binding = useCoreRuntime((state) => state.binding);
    const session = binding?.session;
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const state = Math.round(Number(useCoreValue(`${node.id}.state`) ?? 0));
    const kept = Math.round(Number(useCoreValue(`${node.id}.kept`) ?? 0));
    const layers = layersIn(kept);
    const length = useDialled(node.id, 'length', from.length, Number(data.length ?? 0));
    const [problem, setProblem] = useState('');
    /** Why the last take had no microphone in it, until one is open. */
    const [closed, setClosed] = useState('');
    const hears = useCoreLive((state) => state.input !== null);
    const [over, setOver] = useState(false);

    const nothing = useMemo(() => new LoopMemory(), []);
    const memory = looperSeen(hub, node.id)?.memory ?? nothing;
    const [, setVersion] = useState(memory.version);
    const takeRef = useRef<SVGPathElement>(null);
    const lineRef = useRef<HTMLSpanElement>(null);
    const clockRef = useRef<HTMLSpanElement>(null);

    const first = state === LOOPING.firstTake;
    const recording = first || state === LOOPING.layer;
    const rows = Math.max(1, layers.length + (recording || state === LOOPING.waiting ? 1 : 0));
    const wanted = length.value;

    const sight = useContext(SightContext);
    // What moves with the sound is written straight to the page.
    useEffect(() => {
        const seen = looperSeen(hub, node.id);
        if (!hub || !seen) return;
        let said = { position: 0, seconds: 0, at: performance.now() };
        const look = () => {
            const now = looperNow(hub, node.id);
            if (now.position !== said.position || now.seconds !== said.seconds) said = { ...now, at: performance.now() };
            setVersion(seen.memory.version);
            const take = first ? seen.memory.along(spanOf(now.seconds, wanted)) : seen.memory.take;
            takeRef.current?.setAttribute('d', take ? barsPath(take) : '');
        };
        const off = seen.subscribe(look);
        look();
        const rolling = first || state === LOOPING.playing || state === LOOPING.layer;
        const move = () => {
            // Between two words of the engine it goes on by itself, never far.
            const since = Math.min(0.25, (performance.now() - said.at) / 1000);
            const seconds = first ? said.seconds + since : said.seconds;
            const span = first ? spanOf(seconds, wanted) : said.seconds;
            const along = first ? seconds / span : (said.position + (rolling && span > 0 ? since / span : 0)) % 1;
            lineRef.current?.style.setProperty('--at', along.toFixed(4));
            if (clockRef.current) clockRef.current.textContent = (first ? seconds : along * span).toFixed(1);
        };
        move();
        const stop = rolling ? whileSeen(sight, () => everyLiveInCard(() => { move(); return false; })) : undefined;
        return () => { stop?.(); off(); };
    }, [hub, node.id, state, first, wanted, kept, sight]);

    const fire = useCallback(async (...ports: string[]) => {
        setProblem('');
        for (const port of ports) {
            const [name, layer] = port.split(' ');
            const answer = await (layer ? session?.fire(`${node.id}.${name}`, Number(layer)) : session?.fire(`${node.id}.${name}`));
            if (answer && !answer.ok && !answer.gone) setProblem(answer.reasons.join('; '));
        }
    }, [session, node.id]);

    /** Record, or play what is held and record over it. */
    const record = async () => {
        if (!session) return;
        setProblem('');
        const { refused, shut } = await pressCard(session, 'Record', LOOPER_KIND, node.id);
        setProblem(refused.join('; '));
        setClosed(shut?.why ?? '');
    };

    const busy = recording || state === LOOPING.waiting;
    const full = !busy && layers.length >= LOOPER_LAYERS;
    const says = state === LOOPING.waiting ? HINTS.loopWaiting : recording ? HINTS.loopClose : full ? HINTS.loopFull : HINTS.loopRecord;
    const sounds = state === LOOPING.playing;
    const seconds = Number(useCoreValue(first || !kept ? null : `${node.id}.loop`) ?? 0);

    const carries = (event: DragEvent) => carriesFiles(event.dataTransfer) || event.dataTransfer.types.includes(BLOB_DRAG_TYPE);
    const drop = (event: DragEvent) => {
        setOver(false);
        const sound = soundLetGo(event.dataTransfer);
        if (!sound || !binding) return;
        event.preventDefault();
        event.stopPropagation();
        setProblem('');
        void loadLayer(binding, node.id, sound).then((why) => setProblem(why ?? ''), (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
    };

    // A button that is pressed with the keyboard keeps its keys: they are not the canvas's.
    const keepKeys = (event: KeyboardEvent) => {
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    };
    return <div
        className={`loop-tape${busy ? ' is-recording' : ''}${over ? ' is-drop-target' : ''}`}
        data-core-live-panel="audio.looper"
        data-looper-state={state}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={keepKeys}
        onKeyUp={keepKeys}
        onDragOver={(event) => {
            if (!carries(event)) return;
            event.preventDefault();
            event.stopPropagation();
            setOver(true);
        }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
        onDrop={drop}
    >
        <div className="loop-tape__top">
            {recording && <span className="loop-tape__clock"><span ref={clockRef} />{(!first || wanted > 0) && <span className="loop-tape__of">/</span>}</span>}
            {kept || (first && wanted === 0)
                ? kept ? <Hint {...HINTS.loopLengthSet}><span className="loop-tape__length is-set">{secondsText(seconds)}<small>s</small></span></Hint> : null
                : <LoopLength node={node.id} value={wanted} driven={length.driven || first} set={(next) => (length.turn ? length.turn(next) : updateNodeData<NodeData>(node.id, { length: next }))} />}
            {kept > 0 && !recording && <IconButton variant="node" className="loop-tape__clear" label={`${node.id}: ${HINTS.loopClear.hint}`} hint={HINTS.loopClear} icon={<IconClose size={14} />} onClick={(event) => { event.currentTarget.blur(); void fire('clear'); }} />}
        </div>
        <div className="loop-tape__rows" role="group" aria-label={`${node.id} layers`} style={{ '--rows': rows } as CSSProperties}>
            {layers.map((n) => <Layer key={n} node={node.id} n={n} path={barsPath(memory.layers.get(n) ?? null)} set={Number(data[looperMute(n)] ?? 0) >= 0.5} from={from[looperMute(n)]} file={String(data[looperLayer(n)] ?? '')} drop={() => void fire(`drop ${n}`)} />)}
            {(busy || !layers.length) && <div className={`loop-tape__row${busy ? ' is-take' : ''}${state === LOOPING.waiting ? ' is-waiting' : ''}`}>
                <svg viewBox={`0 0 ${PARTS} 2`} preserveAspectRatio="none" aria-hidden="true"><path ref={takeRef} /></svg>
            </div>}
            {(kept > 0 || first) && <span ref={lineRef} className="loop-tape__line" />}
        </div>
        <div className="loop-tape__keys">
            <TakesPad node={node.id} port="press">
                <Hint {...says}>
                    <button type="button" className="loop-tape__record" aria-label={`${node.id}: ${says.hint}`} aria-pressed={busy} disabled={full} data-looper-press="" {...atOnce(() => void (busy ? fire('press') : record()))}>
                        <span className="loop-tape__mark" />
                    </button>
                </Hint>
            </TakesPad>
            <TakesPad node={node.id} port={sounds ? 'stop' : 'play'}>
                <Hint {...(sounds ? HINTS.loopStop : HINTS.loopPlay)}>
                    <button
                        type="button"
                        className="loop-tape__play"
                        aria-label={`${node.id}: ${sounds ? HINTS.loopStop.hint : HINTS.loopPlay.hint}`}
                        disabled={state === LOOPING.empty || busy}
                        {...atOnce(() => void (sounds ? fire('stop') : fire('play')))}
                    >
                        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                            {sounds ? <rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="currentColor" /> : <path d="M4 2.4 13.2 8 4 13.6Z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />}
                        </svg>
                    </button>
                </Hint>
            </TakesPad>
        </div>
        <span className="loop-tape__says" role="status">{LOOPER_STATES[state]}</span>
        {(problem || (closed && !hears)) && <p className="loop-tape__problem" role="alert">{problem || closed}</p>}
    </div>;
}

/** One layer. Pressed, it is silent or heard again; dragged, it is a sound for anything that plays one. */
function Layer({ node, n, path, set, from, file, drop }: { node: string; n: number; path: string; set: boolean; from: string | undefined; file: string; drop: () => void }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const mute = useDialled(node, looperMute(n), from, Number(set));
    const muted = mute.value >= 0.5;
    const press = () => {
        if (mute.turn) mute.turn(muted ? 0 : 1);
        else if (!mute.driven) updateNodeData<NodeData>(node, { [looperMute(n)]: muted ? 0 : 1 });
    };
    return <div className={`loop-tape__row${muted ? ' is-muted' : ''}`} data-looper-layer={n}>
        <Hint {...(muted ? HINTS.loopUnmute : HINTS.loopMute)}>
            {/* Not a <button>: Firefox drags none. */}
            <div
                role="button"
                tabIndex={0}
                className="loop-tape__layer"
                draggable={Boolean(file)}
                onDragStart={(event) => {
                    event.dataTransfer.setData(BLOB_DRAG_TYPE, file);
                    event.dataTransfer.effectAllowed = 'copy';
                }}
                aria-pressed={muted}
                aria-disabled={mute.driven}
                aria-label={`Layer ${n}${muted ? ', muted' : ''}${mute.driven ? `, by ${from}` : ''}`}
                onClick={(event) => {
                    if (event.detail) event.currentTarget.blur();
                    press();
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        if (!event.repeat) press();
                    }
                    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
                    // Not the card: the layer.
                    event.preventDefault();
                    event.stopPropagation();
                    drop();
                }}
            >
                <svg viewBox={`0 0 ${PARTS} 2`} preserveAspectRatio="none" aria-hidden="true"><path d={path} /></svg>
                {muted && <IconMute size={14} className="loop-tape__muted" />}
            </div>
        </Hint>
        <IconButton variant="node" className="loop-tape__drop" label={`${node}: ${HINTS.loopDrop.hint}, ${n}`} hint={HINTS.loopDrop} icon={<IconClose size={12} />} onClick={drop} />
    </div>;
}

/** How long a loop will be: dragged, scrolled, typed, or turned with the arrow keys. */
function LoopLength({ node, value, driven, set }: { node: string; value: number; driven: boolean; set: (seconds: number) => void }) {
    const socket = useSocket('length');
    const { begin, end } = useGestureBracket();
    const [typed, setTyped] = useState<string | null>(null);
    const hold = useRef<{ x: number; at: number; moved: boolean } | null>(null);
    const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(settle.current), []);

    // On this scale a loop with no length of its own lies above the longest.
    const at = value > 0 ? value : LONGEST + 1;
    const go = (next: number) => {
        const seconds = next > LONGEST ? 0 : Math.max(1, next);
        if (driven || seconds === value) return;
        begin();
        set(seconds);
    };
    const settleSoon = () => {
        clearTimeout(settle.current);
        settle.current = setTimeout(end, SETTLED);
    };
    const step = (by: number) => {
        go((by > 0 ? Math.floor(at) : Math.ceil(at)) + by);
        settleSoon();
    };
    const { ref } = useScrollCapture<HTMLSpanElement>({ enabled: !driven && typed === null, onScroll: ({ scrollingUp }) => step(scrollingUp ? 1 : -1) });

    if (typed !== null) {
        const keep = () => {
            const seconds = Number.parseFloat(typed.replace(',', '.'));
            setTyped(null);
            if (Number.isFinite(seconds) && seconds >= 0) set(seconds > LONGEST ? 0 : seconds);
        };
        return <Input autoFocus mono className="loop-tape__type" inputMode="decimal" aria-label={`${node} length in seconds`} value={typed} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setTyped(event.target.value)} onBlur={keep} onKeyDown={(event) => {
            if (event.key === 'Enter') keep();
            else if (event.key === 'Escape') setTyped(null);
            event.stopPropagation();
        }} />;
    }
    return <>
        {socket}
        <Hint {...HINTS.loopLength}>
            <span
                ref={ref}
                className={`loop-tape__length${driven ? ' is-set' : ''}`}
                role="slider"
                tabIndex={driven ? -1 : 0}
                aria-disabled={driven}
                aria-label={`${node} length`}
                aria-valuemin={1}
                aria-valuemax={LONGEST + 1}
                aria-valuenow={at}
                aria-valuetext={value > 0 ? `${secondsText(value)} seconds` : 'as long as it is played'}
                onPointerDown={(event: PointerEvent<HTMLSpanElement>) => {
                    if (event.button !== 0 || driven) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    hold.current = { x: event.clientX, at, moved: false };
                }}
                onPointerMove={(event) => {
                    const held = hold.current;
                    if (!held) return;
                    const by = Math.round((event.clientX - held.x) / SECOND);
                    if (by) held.moved = true;
                    if (held.moved) go(Math.min(LONGEST + 1, Math.round(held.at) + by));
                }}
                onPointerUp={() => {
                    const held = hold.current;
                    hold.current = null;
                    end();
                    if (held && !held.moved) setTyped(value > 0 ? secondsText(value) : '');
                }}
                onPointerCancel={() => { hold.current = null; end(); }}
                onKeyDown={(event) => {
                    const by = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
                    if (by) step(by);
                    else if (event.key === 'Enter') setTyped(value > 0 ? secondsText(value) : '');
                    else return;
                    event.preventDefault();
                    event.stopPropagation();
                }}
            >{value > 0 ? <>{secondsText(value)}<small>s</small></> : '∞'}</span>
        </Hint>
    </>;
}
