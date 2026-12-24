/**
 * The face of `audio.decks`: a strip for each sound, full where it is heard.
 * During a change one seam runs from left to right through both strips: the one
 * that comes fills behind it, the one that goes empties. One that waits is
 * framed by a line that closes as its moment comes. A press on a strip brings
 * it in.
 */

import { useCallback, useContext, useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { Hint, NodeFold, useNodeRest } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { readCable } from '../../../core/cableFeed';
import { songCalled } from '../../../core/coreLibrary';
import type { FoundSong } from '../../../core/coreSongs';
import { parseBlobRef } from '../../../core/coreLive';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useSong } from '../../../core/coreSongs';
import { useCoreTransport } from '../../../core/coreTransport';
import { BARS, DECK_ROWS, isKept, LENGTHS, namesRow, playersIn, rowGo, rowInput, rowLevel } from '../../../core/decks';
import { callRow } from '../../../core/decksRun';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { PLAYER } from '../../../core/playsAtOnce';
import { lineBeats } from '../../../core/songGrid';
import { useCoreValue } from '../../../core/useCoreValue';
import { useOnScreen } from '../../../core/useCorePicture';
import { nodeName } from '../../../engine/registry';
import { HINTS } from '../../../hints';
import { everyLiveInCard } from '../../../motion/live';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useLibraryStore } from '../../../store/libraryStore';
import { atOnce, useGestureBracket } from '../nodeControls';
import { SocketContext } from '../sockets';
import { useDialled } from '../useDialled';
import { useClosing, useColours, type Colours } from '../drawn/songHooks';
import { loudest, paintWave, SHARP } from '../drawn/songTiles';
import './audio.decks.css';

/** The picture in a strip. */
const WIDTH = 320;
const HIGH = 26;
/** A bar of what was heard lately: how wide with its gap, and how long. */
const BAR = 4;
const LASTS = 0.07;

/** `start` for the next bar, and for the next phrase. */
const BAR_LINE = 2;
const PHRASE = 3;

export default function DeckRows({ node }: { node: GraphNode }) {
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const root = useRef<HTMLDivElement>(null);
    const seen = useOnScreen(root);
    const colours = useColours(root);
    const hub = useCoreRuntime((state) => state.hub);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const socketOf = useContext(SocketContext);
    const { open } = useNodeRest();
    // A place for one more, while there is something in the hand to put there.
    const offered = useCanvasStore((state) => state.isConnecting);

    const says = (port: string) => Number(useCoreValue(`${node.id}.${port}`) ?? 0); // eslint-disable-line react-hooks/rules-of-hooks -- always the same three
    const [front, coming, waiting] = [says('front'), says('coming'), says('waiting')];
    const bars = useDialled(node.id, 'bars', driven.bars, Number(data.bars ?? BARS));
    const start = useDialled(node.id, 'start', driven.start, Number(data.start ?? PHRASE)).value;
    const perBar = useCoreTransport((state) => state.status?.meter[0] ?? 4);

    useEffect(() => {
        if (!hub || !seen) return undefined;
        const show = (value: string | undefined) => root.current?.style.setProperty('--along', `${((Number(value) || 0) * 100).toFixed(2)}%`);
        show(hub.get(`${node.id}.progress`));
        return hub.subscribe(`${node.id}.progress`, show);
    }, [hub, seen, node.id, coming]);
    const patch = useCoreRuntime((state) => state.binding?.session.patch);
    const [player] = patch && waiting ? playersIn(patch, node.id, waiting) : [];
    const runs = useCoreValue(player ? `${player}.playing` : null) === '1';
    // As on the song's own card.
    const line = patch && player && (runs || isKept(patch, player)) ? BAR_LINE : start;
    useClosing(seen && waiting > 0, lineBeats(line, perBar), useCallback((share: number) => root.current?.style.setProperty('--closed', (1 - share).toFixed(4)), []));

    const wired = DECK_ROWS.filter((row) => rowInput(row) in driven);
    const free = offered || !wired.length ? DECK_ROWS.find((row) => !wired.includes(row)) : undefined;
    const stateOf = (row: number) => (row === coming ? 'coming' : row === front ? (coming ? 'leaving' : 'front') : row === waiting ? 'waiting' : 'resting');

    return <div ref={root} className="deck-rows" data-core-live-panel="audio.decks" onMouseDown={(event) => event.stopPropagation()}>
        {[...wired, ...(free ? [free] : [])].sort((a, b) => a - b).map((row) => <div key={row} className="deck-rows__row">
            {socketOf(rowInput(row))}
            {row === free
                ? <div className="deck-rows__free" />
                : <Strip node={node.id} row={row} state={stateOf(row)} waits={row === waiting} colours={colours} seen={seen} open={Boolean(open)} level={Number(data[rowLevel(row)] ?? 0)} levelFrom={driven[rowLevel(row)]} />}
            {row !== free && socketOf(rowGo(row))}
        </div>)}
        {wired.length > 0 && <NodeFold><div className="deck-rows__bars" role="group" aria-label={`${node.id} bars`}>
            {LENGTHS.map((length) => <Hint key={length} hint={`${HINTS.decksBars.hint}, ${length} bars`}><button
                type="button"
                aria-label={`${node.id}: ${length} bars`}
                aria-pressed={bars.value === length}
                disabled={bars.driven}
                onClick={(event) => {
                    if (event.detail) event.currentTarget.blur();
                    updateNodeData<NodeData>(node.id, { bars: length });
                }}
            >{length}</button></Hint>)}
        </div></NodeFold>}
    </div>;
}

interface StripProps {
    node: string;
    row: number;
    state: string;
    waits: boolean;
    colours: Colours | null;
    seen: boolean;
    open: boolean;
    level: number;
    levelFrom: string | undefined;
}

function Strip({ node, row, state, waits, colours, seen, open, level, levelFrom }: StripProps) {
    const binding = useCoreRuntime((store) => store.binding);
    const session = binding?.session;
    const names = session ? namesRow(session, `${node}.${rowInput(row)}`) : [];
    const songs = names.filter((name) => session?.patch.nodes.get(name)?.kind === PLAYER);
    const kept = useLibraryStore((state) => state.items);
    const name = useGraphStore((store) => names.map((id) => {
        const source = store.nodes.get(id);
        const song = songs.includes(id) && parseBlobRef(String((source?.data as Record<string, unknown> | undefined)?.song ?? ''));
        return song ? songCalled(kept, song) : source ? nodeName(source) : id;
    }).join(' + '));
    const player = songs.length === 1 ? songs[0]! : null;
    const from = session?.patch.wires.get(`${node}.${rowInput(row)}`);

    return <div className={`deck-rows__strip is-${state}${waits ? ' is-called' : ''}`} data-deck-row={row} data-deck-state={waits ? 'waiting' : state}>
        {/* Twice the same: as it rests, and as it is heard, of which the seam shows a part. */}
        {(['still', 'heard'] as const).map((layer) => <div key={layer} className={`deck-rows__layer is-${layer}`} aria-hidden="true">
            <span className="deck-rows__name">{name}</span>
        </div>)}
        {player ? <SongRow player={player} colours={colours} seen={seen} /> : from && <SoundRow from={from} colours={colours} seen={seen} />}
        {waits && <svg className="deck-rows__edge" aria-hidden="true"><rect className="deck-rows__track" x="2.5" y="2.5" rx="8" pathLength="1" /><rect className="deck-rows__closing" x="2.5" y="2.5" rx="8" pathLength="1" /></svg>}
        <Hint {...(waits || state === 'coming' ? HINTS.decksBack : HINTS.decksGo)}><button
            type="button"
            className="deck-rows__press"
            aria-label={`${node}: ${name}`}
            aria-pressed={state === 'front' || state === 'coming'}
            {...atOnce(() => { if (binding) void callRow(binding, node, row); })}
        /></Hint>
        {(open || level > 0 || levelFrom) && <Level node={node} row={row} value={level} from={levelFrom} />}
    </div>;
}

/** Paints both layers of a strip's picture alike, each in its colours. */
function Pictures({ canvases, children }: { canvases: RefObject<Array<HTMLCanvasElement | null>>; children?: React.ReactNode }) {
    return <>{(['still', 'heard'] as const).map((layer, i) => <div key={layer} className={`deck-rows__layer is-${layer}`} aria-hidden="true">
        <canvas ref={(canvas) => { canvases.current[i] = canvas; }} className="deck-rows__picture" width={WIDTH * SHARP} height={HIGH * SHARP} />
        {children}
    </div>)}</>;
}

/** The whole song, and where it is. */
function SongRow({ player, colours, seen }: { player: string; colours: Colours | null; seen: boolean }) {
    const { hub, binding } = useCoreRuntime.getState();
    const ref = useGraphStore((store) => String((store.nodes.get(player)?.data as Record<string, unknown> | undefined)?.song ?? ''));
    const hash = parseBlobRef(ref)?.hash;
    const missing = useCoreLive((state) => Boolean(hash && state.missing.has(hash)));
    const read = useSong(binding?.session, hash, !missing);
    const song: FoundSong | null = read && !('why' in read) ? read : null;
    const canvases = useRef<Array<HTMLCanvasElement | null>>([]);
    const places = useRef<HTMLSpanElement>(null);
    const seconds = song?.seconds ?? 0;
    useEffect(() => {
        if (!colours) return;
        canvases.current.forEach((canvas, heard) => {
            const to = canvas?.getContext('2d');
            if (!to) return;
            to.clearRect(0, 0, WIDTH * SHARP, HIGH * SHARP);
            if (song) paintWave(to, song.bands, 0, WIDTH * SHARP, song.bands.length / 3 / (WIDTH * SHARP), HIGH * SHARP, loudest(song.bands), heard ? colours.heard : colours.wave);
        });
    }, [song, colours]);
    useEffect(() => {
        if (!hub || !seen || !seconds) return undefined;
        const show = (value: string | undefined) => places.current?.style.setProperty('transform', `translateX(${(Math.min(1, Math.max(0, (Number(value) || 0) / seconds)) * WIDTH).toFixed(1)}px)`);
        show(hub.get(`${player}.position`));
        return hub.subscribe(`${player}.position`, show);
    }, [hub, seen, seconds, player]);
    return <><Pictures canvases={canvases} />{song && <span ref={places} className="deck-rows__place" />}</>;
}

/** What was heard there lately, as it runs out of the strip to the left. */
function SoundRow({ from, colours, seen }: { from: string; colours: Colours | null; seen: boolean }) {
    const hub = useCoreRuntime((state) => state.hub);
    const canvases = useRef<Array<HTMLCanvasElement | null>>([]);
    const heard = useMemo(() => ({ bars: new Array<number>(Math.ceil(WIDTH / BAR) + 2).fill(0), peak: 0, along: 0 }), []);
    useEffect(() => {
        if (!hub || !seen || !colours) return undefined;
        const paint = () => canvases.current.forEach((canvas, layer) => {
            const to = canvas?.getContext('2d');
            if (!to) return;
            to.clearRect(0, 0, WIDTH * SHARP, HIGH * SHARP);
            to.fillStyle = (layer ? colours.heard : colours.wave)[0];
            heard.bars.forEach((peak, i) => {
                const high = Math.max(1, Math.min(1, peak) ** 0.7 * (HIGH / 2)) * SHARP;
                to.fillRect((WIDTH - (heard.bars.length - i - 1 + heard.along) * BAR) * SHARP, (HIGH / 2) * SHARP - high, (BAR - 1.5) * SHARP, high * 2);
            });
        });
        const offs = [
            hub.subscribe(from, (said) => {
                const reading = said === undefined ? null : readCable({ flow: 'stream', type: 'audio' }, said);
                heard.peak = Math.max(heard.peak, reading?.carries === 'sound' ? reading.peak : 0);
            }),
            everyLiveInCard((seconds) => {
                // Nobody looked for a while: what is drawn is long over, and the peak is that of all the time since.
                if (seconds > 1) {
                    heard.bars.fill(0);
                    heard.peak = 0;
                }
                heard.along += Math.min(0.2, seconds) / LASTS;
                while (heard.along >= 1) {
                    heard.bars.push(heard.peak);
                    heard.bars.shift();
                    heard.peak = 0;
                    heard.along -= 1;
                }
                paint();
                return false;
            }),
        ];
        return () => offs.forEach((off) => off());
    }, [hub, seen, colours, from, heard]);
    return <Pictures canvases={canvases} />;
}

/** How loud a row stays while another is in front: the line along its foot, filled so far. */
function Level({ node, row, value, from }: { node: string; row: number; value: number; from: string | undefined }) {
    const { begin, end } = useGestureBracket();
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const port = rowLevel(row);
    const level = useDialled(node, port, from, value);
    const set = (to: number) => updateNodeData<NodeData>(node, { [port]: Number(Math.min(1, Math.max(0, to)).toFixed(2)) });
    const turn = (event: PointerEvent<HTMLElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        const along = (event.clientX - box.left) / Math.max(1, box.width);
        set(along < 0.03 ? 0 : along);
    };
    return <Hint {...HINTS.decksLevel}><div
        className="deck-rows__level"
        role="slider"
        tabIndex={0}
        aria-label={`${node}: ${HINTS.decksLevel.hint}, ${row}`}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={level.value}
        aria-disabled={level.driven}
        style={{ '--level': level.value } as React.CSSProperties}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
            if (event.button !== 0 || level.driven) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            begin();
            turn(event);
        }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) turn(event); }}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={(event: KeyboardEvent) => {
            const by = event.key === 'ArrowRight' ? 0.05 : event.key === 'ArrowLeft' ? -0.05 : 0;
            if (!by || level.driven) return;
            event.preventDefault();
            event.stopPropagation();
            set(level.value + by);
        }}
    ><span /></div></Hint>;
}
