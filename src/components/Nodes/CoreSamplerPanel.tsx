/**
 * The Sampler card on the core: the old Sampler face and its key map
 * (Sampler Visual), drawn on an `audio.sampler` node.
 *
 * - **The slot is zone 1.** The same clip card the old card was
 *   (`WaveformView`: the trace, the name, the length), dragged out onto the
 *   canvas, a track or another sampler as the bytes it names, and a well for a
 *   sound file, a library row or a take dropped on it. "Library…" opens the
 *   library beside the canvas, and the sound chosen there goes into the slot.
 *   A file goes to the engine as a blob (`loadBlob`); what the project keeps
 *   is named by its hash: nothing is copied.
 * - **ROOT** is `root1`: the key that plays the sample at its own pitch,
 *   scrolled a semitone at a time or typed, or left to the file (-1), which is
 *   what the kind reads when the file's `smpl` chunk names one.
 * - **More zones.** The kind plays up to eight samples, each from its root,
 *   and a note plays the zone nearest to it: the old card's one sample grows
 *   into a list, one row a zone.
 * - **The key map** is what the old Sampler Visual answered, "which key does
 *   what": the keyboard, each key shaded by the zone it plays and each root
 *   marked by its zone's number, the keys sounding lit.
 * - **The pads** (`drawn/SamplePads.tsx`): sounds on keys that lie side by side are hit
 *   on the card. A sampler with no sound yet is one empty pad and nothing else.
 *
 * At rest the card is its picture: the pads, or the wave with its key map. The
 * rest waits in its fold.
 *
 * Every change is an edit of the patch, one step of undo, as on any face.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button, Callout, Hint, IconButton, IconClose, List, ListRow, NodeFold, ValueScrubber, WaveformView } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import type { GraphNode, NodeData } from '../../engine/types';
import { parseBlobRef, soundCalled } from '../../core/coreLive';
import { sentShare, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { loadBlob, sampleInfoOf, sampleProblem, setSound, soundLetGo, type SampleInfo, type SampleLoad, type SoundLetGo } from '../../core/coreSamples';
import { asSample } from '../../core/playerSongs';
import { AS_PADS, keepOnPad, speakerFor } from '../../core/keepHeard';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { freePad, freeZone, listedZones, padsOf, rootPort, zoneForKey, zonePort, zonesOf, type Zone } from '../../core/coreSampler';
import { useHeld, notesSourceOf } from '../../core/useHeldKeys';
import { useGraphStore } from '../../store/graphStore';
import { carriesFiles } from '../../utils/droppedFiles';
import { useScrollCapture, type ScrollData } from '../../hooks/useScrollCapture';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { isBlackKey, noteLabel } from '../controls/noteNames';
import { SamplePads } from './drawn/SamplePads';
import { useFromLibrary } from './useFromLibrary';
import './SamplerNode.css';
import './CoreSamplerPanel.css';

const carries = (event: DragEvent) => carriesFiles(event.dataTransfer) || event.dataTransfer.types.includes(BLOB_DRAG_TYPE);

/**
 * Loading into a zone: a file, a sound of the library, or nothing (taking it out).
 * Each action on a zone takes its turn, and a file still being read when a
 * later one comes neither sets the zone nor reports: the later choice stands.
 */
function useZoneLoader(node: GraphNode, fresh: boolean) {
    const binding = useCoreRuntime((state) => state.binding);
    const [loads, setLoads] = useState<Record<number, SampleLoad | null>>({});
    const turns = useRef<Record<number, number>>({});
    const turn = (n: number) => {
        const mine = (turns.current[n] ?? 0) + 1;
        turns.current[n] = mine;
        return () => turns.current[n] === mine;
    };
    const report = (n: number, still: () => boolean) => (load: SampleLoad | null) => {
        if (still()) setLoads((was) => ({ ...was, [n]: load }));
    };
    const refused = (n: number, still: () => boolean) => (error: Error) => report(n, still)({ stage: 'refused', name: '', reason: error.message });
    /** With the key it sounds at, when it is a new pad. */
    const keyed = (n: number, root: number | undefined) => (root === undefined ? undefined : { [rootPort(n)]: String(root), ...(fresh ? AS_PADS : {}) });
    const file = (n: number, chosen: File | undefined, root?: number) => {
        if (!chosen || !binding) return;
        const still = turn(n);
        report(n, still)({ stage: 'reading', name: chosen.name });
        void loadBlob(binding, node.id, zonePort(n), chosen, report(n, still), 'wav', still, keyed(n, root));
    };
    const constant = (n: number, named: string, root?: number) => {
        if (!binding) return;
        const still = turn(n);
        void asSample(binding.session, named).then((read) => still() && setSound(binding, node.id, zonePort(n), read, keyed(n, root)))
            .then((ok) => ok && report(n, still)(null), refused(n, still));
    };
    const take = (n: number, what: SoundLetGo, root?: number) => {
        if ('constant' in what) return void whenKept(what.constant, (named) => constant(n, named, root));
        const still = turn(n);
        void what.file().then((read) => still() && file(n, read, root), () => undefined);
    };
    /** Take a zone's sample out, and a later zone's root with it, as one step of undo. */
    const clear = (n: number) => {
        if (!binding) return;
        report(n, turn(n))(null);
        // A row past the first goes with its root; zone 1's ROOT stays on the card for the next sample.
        // Only what is written is unset (the engine refuses the rest), and a wired root stays with its wire.
        const data = node.data as Record<string, unknown> & { coreDriven?: Record<string, string> };
        const ports = [
            ...(data[zonePort(n)] ? [zonePort(n)] : []),
            ...(n > 1 && typeof data[rootPort(n)] === 'number' && (data[rootPort(n)] as number) >= 0 && !data.coreDriven?.[rootPort(n)] ? [rootPort(n)] : []),
        ];
        if (ports.length) void binding.setInput(node.id, ports[0]!, null, 'Remove sample', Object.fromEntries(ports.slice(1).map((port) => [port, null])));
    };
    return { loads, file, take, clear };
}

/** The roots and shapes of the samples the zones name, read from the engine's bytes once each. */
function useSampleInfos(zones: readonly Zone[]): ReadonlyMap<string, SampleInfo> {
    const session = useCoreRuntime((state) => state.binding?.session);
    const missing = useCoreLive((state) => state.missing);
    const [infos, setInfos] = useState<ReadonlyMap<string, SampleInfo>>(new Map());
    const hashes = zones.map((zone) => parseBlobRef(zone.constant)?.hash).filter((hash): hash is string => Boolean(hash) && !missing.has(hash!));
    const key = hashes.join(' ');
    useEffect(() => {
        if (!session || !key) return;
        let alive = true;
        for (const hash of key.split(' ')) {
            void sampleInfoOf(session, hash).then((info) => {
                if (alive && info) setInfos((was) => (was.get(hash) === info ? was : new Map(was).set(hash, info)));
            });
        }
        return () => {
            alive = false;
        };
    }, [session, key]);
    return infos;
}

/**
 * A root: the note, scrolled a semitone or typed as a MIDI number; -1 (or
 * nothing typed) leaves it to the file. A root a wire drives says by what.
 */
const RootValue = memo(function RootValue({ node, zone, from, label }: { node: string; zone: Zone; from: string | undefined; label: string }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const set = useCallback((value: number) => {
        if (!Number.isFinite(value)) return;
        const next = value < 0 ? -1 : Math.min(127, Math.round(value));
        if (next !== zone.set) updateNodeData<NodeData>(node, { [rootPort(zone.n)]: next });
    }, [node, zone.n, zone.set, updateNodeData]);
    const onScroll = useCallback((scroll: ScrollData) => {
        if (from) return;
        set(Math.round(zone.root) + (scroll.scrollingUp ? 1 : -1));
    }, [from, set, zone.root]);
    const { ref } = useScrollCapture<HTMLSpanElement>({ onScroll, capture: true });
    const fromFile = zone.set < 0;
    const display = from ? `← ${from}` : `${noteLabel(Math.round(zone.root))}${fromFile ? ' · file' : ''}`;
    return <span ref={ref} className="sampler-root core-sampler__root">
        <Hint {...HINTS.samplerRoot} hint={from ? `Driven by ${from}` : HINTS.samplerRoot.hint} explain={from ? undefined : HINTS.samplerRoot.explain}><ValueScrubber
            label={label}
            value={zone.set}
            display={display}
            editable={!from}
            onCommit={set}
            aria-label={`Zone ${zone.n} root, ${from ? `driven by ${from}` : noteLabel(Math.round(zone.root))}${fromFile && !from ? ', from the file' : ''}`}
        /></Hint>
    </span>;
});

type FromLibrary = ReturnType<typeof useFromLibrary<number>>;

/** The well for zone 1: the old card's slot. */
function MainSlot({ node, zone, info, loader, library, from }: { node: GraphNode; zone: Zone; info: SampleInfo | undefined; loader: ReturnType<typeof useZoneLoader>; library: FromLibrary; from: string | undefined }) {
    const ref = parseBlobRef(zone.constant);
    const missing = useCoreLive((state) => (ref ? state.missing.get(ref.hash) : undefined));
    const sending = useCoreLive((state) => (ref ? sentShare(state.sending[ref.hash]) : null));
    const [over, setOver] = useState(false);
    const shown = info && !missing ? info.shape : null;
    const name = ref ? soundCalled(ref) : 'sample';
    const wanted = over || library.waits === 1;
    const drop = (event: DragEvent) => {
        setOver(false);
        const sound = from ? null : soundLetGo(event.dataTransfer);
        if (!sound) return;
        event.preventDefault();
        event.stopPropagation();
        loader.take(1, sound);
    };
    return <>
        <div
            className={`sampler-slot${wanted ? ' is-drop-target' : ''}${shown ? ' has-sample' : ''}`}
            onDragOver={(event) => {
                if (from || !carries(event)) return;
                event.preventDefault();
                event.stopPropagation();
                setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            data-sample-state={missing ? 'missing' : ref ? 'loaded' : 'empty'}
        >
            {from
                ? <Hint hint={`The sample comes from ${from}`}><p className="sampler-empty__hint">← {from}</p></Hint>
                : shown
                    ? <Hint {...HINTS.samplerClip} describe={false}><WaveformView
                        className="sampler-clip"
                        peaks={shown.peaks}
                        durationLabel={`${shown.seconds.toFixed(2)} s`}
                        name={name}
                        draggable
                        dropTarget={wanted}
                        onDragStart={(event) => {
                            event.dataTransfer.setData(BLOB_DRAG_TYPE, zone.constant);
                            event.dataTransfer.effectAllowed = 'copy';
                        }}
                    /></Hint>
                    : ref && !missing
                        ? <p className="sampler-empty__hint" role="status">{name}…</p>
                        : <Hint {...(missing ? HINTS.samplerMissing : HINTS.samplerEmpty)} describe={false}>
                            <Button variant="secondary" className="sampler-load" onClick={() => library.press(1)}>{missing ? `Supply ${name}…` : 'Choose a sound…'}</Button>
                        </Hint>}
        </div>
        {missing && <Callout variant="warning" title="Sample missing" aria-label={`${node.id} sample missing`}>
            {sampleProblem(missing)}
            <Button variant="secondary" className="core-sample__relink" onClick={() => useCoreRelink.getState().show()}>Find missing samples…</Button>
        </Callout>}
        {sending !== null && <p className="core-sample__progress" role="status">Sending {sending}%</p>}
    </>;
}

/** A zone past the first: its sample, its root, and the way to replace or remove it. */
const ZoneRow = memo(function ZoneRow({ node, zone, pad, loader, waits, onAsk, from, rootFrom, missing }: { node: string; zone: Zone; pad: boolean; loader: ReturnType<typeof useZoneLoader>; waits: boolean; onAsk: (zone: number) => void; from: string | undefined; rootFrom: string | undefined; missing: boolean }) {
    const [over, setOver] = useState(false);
    const ref = parseBlobRef(zone.constant);
    const name = from ? `← ${from}` : ref ? soundCalled(ref) : 'no sample';
    const load = loader.loads[zone.n];
    return <ListRow
        className={`core-sampler__zone${over || waits ? ' is-drop-target' : ''}${missing ? ' is-missing' : ''}`}
        data-sampler-zone={zone.n}
        aria-label={`Zone ${zone.n}: ${name}${missing ? ', missing' : ''}`}
        draggable={Boolean(ref) && !missing}
        onDragStart={(event) => {
            if (!ref) return;
            event.dataTransfer.setData(BLOB_DRAG_TYPE, zone.constant);
            event.dataTransfer.effectAllowed = 'copy';
        }}
        onDragOver={(event) => {
            if (from || !carries(event)) return;
            event.preventDefault();
            event.stopPropagation();
            setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
            setOver(false);
            const sound = from ? null : soundLetGo(event.dataTransfer);
            if (!sound) return;
            event.preventDefault();
            event.stopPropagation();
            loader.take(zone.n, sound);
        }}
        actions={from ? undefined : <>
            {(!pad || missing) && <Button variant="ghost" className="core-sampler__zone-load" aria-label={`Zone ${zone.n}: ${missing ? 'supply' : ref ? 'replace' : 'load'}`} onClick={() => onAsk(zone.n)}>
                {missing ? 'Supply…' : ref ? 'Replace…' : 'Load…'}
            </Button>}
            <IconButton variant="ghost" label={`Remove zone ${zone.n}`} title={`Remove zone ${zone.n}`} onClick={() => loader.clear(zone.n)} icon={<IconClose size={12} />} />
        </>}
    >
        {!pad && <span className="core-sampler__zone-n">{zone.n}</span>}
        <Hint hint={load?.stage === 'refused' ? load.reason : from || (ref && soundCalled(ref)) || undefined}><span className="core-sampler__zone-name">
            {load && load.stage !== 'done' && load.stage !== 'refused' ? `${load.stage}…` : load?.stage === 'refused' ? 'refused' : name}
        </span></Hint>
        {zone.constant && (!pad || rootFrom) && <RootValue node={node} zone={zone} from={rootFrom} label="" />}
    </ListRow>;
});

/** The key that plays a zone at its own pitch: its root, moved back by `transpose`. */
const rootKeyOf = (zone: Zone, transpose: number) => Math.round(zone.root) - transpose;

/** The keys the map spans: two octaves either side of middle C, and every root key beyond them. */
function spanOf(zones: readonly Zone[], transpose: number): [number, number] {
    const roots = zones.filter((zone) => zone.constant).map((zone) => rootKeyOf(zone, transpose));
    const low = Math.max(0, 12 * Math.floor(Math.min(36, ...roots) / 12));
    const high = Math.min(127, 12 * Math.ceil((Math.max(96, ...roots) + 1) / 12));
    return [low, high];
}

/**
 * The key map: which zone each key plays, its root marked by the zone's
 * number, the keys sounding lit. What the old Sampler Visual answered.
 */
const KeyMap = memo(function KeyMap({ node, zones, transpose, notesFrom }: { node: string; zones: readonly Zone[]; transpose: number; notesFrom: string | null }) {
    const held = useHeld(notesFrom ?? '');
    const [low, high] = spanOf(zones, transpose);
    const keys = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    const whites = keys.filter((key) => !isBlackKey(key));
    const loaded = zones.filter((zone) => zone.constant);
    // Zones on one root key: the mark is the zone that key plays (the lower root, then the lower zone, as `zoneForKey`).
    const rootKeys = new Map<number, number>();
    for (const zone of loaded) {
        const key = rootKeyOf(zone, transpose);
        const marked = rootKeys.get(key);
        if (marked === undefined || zone.root < zones[marked - 1]!.root) rootKeys.set(key, zone.n);
    }
    const whiteBefore = (key: number) => whites.filter((white) => white < key).length;
    const nameOf = (n: number) => parseBlobRef(zones[n - 1]?.constant ?? '')?.name || `zone ${n}`;
    return <div className="core-sampler__map" role="group" aria-label={`${node} key map`} style={{ '--core-map-whites': whites.length } as React.CSSProperties}>
        <div className="core-sampler__map-roots" aria-hidden="true">
            {[...rootKeys].filter(([key]) => key >= low && key <= high).map(([key, n]) => <span
                key={n}
                className="core-sampler__map-root"
                style={{ '--core-map-at': whiteBefore(key) + (isBlackKey(key) ? 0 : 0.5) } as React.CSSProperties}
            >{n}</span>)}
        </div>
        <div className="core-sampler__map-keys">
            {keys.map((key) => {
                const zone = loaded.length ? zoneForKey(zones, key, transpose) : null;
                const black = isBlackKey(key);
                const title = zone ? `${noteLabel(key)} plays zone ${zone} (${nameOf(zone)})` : `${noteLabel(key)}: no sample`;
                return <Hint key={key} hint={title} describe={false}><span
                    className={`core-sampler__key${black ? ' is-black' : ''}${zone === null ? ' is-silent' : zone % 2 ? ' is-odd' : ' is-even'}${rootKeys.get(key) ? ' is-root' : ''}${held.has(key) ? ' is-held' : ''}`}
                    style={{ '--core-map-at': black ? whiteBefore(key) - 0.3 : whiteBefore(key) } as React.CSSProperties}
                    data-map-key={key}
                    data-map-zone={zone ?? ''}
                /></Hint>;
            })}
        </div>
        <div className="core-sampler__map-ends" aria-hidden="true"><span>{noteLabel(low)}</span><span>{noteLabel(high)}</span></div>
    </div>;
});

/** `audio.sampler`: the old Sampler card, its zones and its key map. `children` stand with what waits in its fold. */
export function SamplerPanel({ node, children }: { node: GraphNode; children?: ReactNode }) {
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const missing = useCoreLive((state) => state.missing);
    const bare = useMemo(() => zonesOf(data), [data]);
    /** With no sample at all it begins as pads. */
    const fresh = bare.every(({ n, constant }) => !constant && !driven[zonePort(n)]);
    const loader = useZoneLoader(node, fresh);
    const infos = useSampleInfos(bare);
    const zones = useMemo(() => {
        const roots = new Map([...infos].map(([hash, info]) => [hash, info.root]));
        return zonesOf(data, roots);
    }, [data, infos]);
    const notesFrom = notesSourceOf(node.id, data.coreDriven);
    const transpose = typeof data.transpose === 'number' ? data.transpose : 0;
    const first = zones[0]!;
    // Every zone past the first that holds a sample, has a root set or is wired.
    const shownMore = listedZones(zones).filter((zone) => zone.n > 1).concat(zones.filter((zone) => zone.n > 1 && !zone.constant && zone.set < 0 && driven[zonePort(zone.n)])).sort((a, b) => a.n - b.n);
    const free = freeZone(zones, driven);
    const pads = useMemo(() => padsOf(zones, data.pedal), [zones, data.pedal]);
    const hit = pads.length > 0;
    const newRoot = hit || fresh ? freePad(pads) : undefined;
    const binding = useCoreRuntime((state) => state.binding);
    const speaker = useCoreRuntime((state) => (hit || fresh) && state.binding ? speakerFor(state.binding, node.id) : null);
    const take = (zone: number, sound: SoundLetGo) => loader.take(zone, sound, zone === free ? newRoot : undefined);
    const library = useFromLibrary(node, take);
    const rows = hit ? pads : shownMore;
    const zoneOf = useCallback((key: number) => zoneForKey(zones, key, transpose), [zones, transpose]);
    const isMissing = ({ constant }: Zone) => missing.has(parseBlobRef(constant)?.hash ?? '');
    /** What comes into a zone that has no row of its own to say it. */
    const load = (hit ? [free] : [1, free]).map((n) => (n === null ? null : loader.loads[n])).find((one) => one && one.stage !== 'done');
    return <div className="core-sampler sampler-body" data-core-live-panel="audio.sampler" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    }}>
        {hit || fresh
            ? <SamplePads
                node={node.id}
                zones={pads}
                infos={infos}
                transpose={transpose}
                from={driven.notes}
                zoneOf={zoneOf}
                carries={carries}
                onSound={loader.take}
                room={free !== null && newRoot !== undefined}
                speaker={speaker}
                onKeep={(what) => (binding ? keepOnPad(binding, node.id, what) : Promise.resolve(false))}
                onNew={(sound) => { if (free !== null) take(free, sound); }}
                onAsk={() => { if (free !== null) library.press(free); }}
                waits={library.waits !== null && library.waits === free}
            />
            : <>
                <MainSlot node={node} zone={first} info={infos.get(parseBlobRef(first.constant)?.hash ?? '')} loader={loader} library={library} from={driven[zonePort(1)]} />
                <KeyMap node={node.id} zones={zones} transpose={transpose} notesFrom={notesFrom} />
            </>}
        {load?.stage === 'refused'
            ? <p className="core-sample__problem" role="alert">{load.reason}</p>
            : load && <p className="core-sample__progress" role="status" aria-label={`${load.name}: ${load.stage}`}>{load.stage}…</p>}
        {/* A zone with a cable is seen where that ends, and a sample that is missing is asked for. */}
        {!fresh && <NodeFold shown={rows.some((zone) => driven[zonePort(zone.n)] || driven[rootPort(zone.n)] || isMissing(zone))}><div className="sampler-body">
            {!hit && !driven[zonePort(1)] && <div className="sampler-slot-row">
                <RootValue node={node.id} zone={first} from={driven[rootPort(1)]} label="ROOT" />
                {first.constant && <span className="core-sampler__actions">
                    <Button variant="ghost" onClick={() => library.press(1)} aria-label={`Replace ${soundCalled(parseBlobRef(first.constant)!)}`}>Replace…</Button>
                    <IconButton variant="ghost" className="sampler-clear" label={`Remove ${soundCalled(parseBlobRef(first.constant)!)}`} title="Remove sample" onClick={() => loader.clear(1)} icon={<IconClose size={14} />} />
                </span>}
            </div>}
            {rows.length > 0 && <List className={`core-sampler__zone-list${hit ? ' is-pads' : ''}`} aria-label={`${node.id} more zones`}>
                {rows.map((zone) => <ZoneRow
                    key={zone.n}
                    node={node.id}
                    zone={zone}
                    pad={hit}
                    loader={loader}
                    waits={library.waits === zone.n}
                    onAsk={library.press}
                    from={driven[zonePort(zone.n)]}
                    rootFrom={driven[rootPort(zone.n)]}
                    missing={isMissing(zone)}
                />)}
            </List>}
            {!hit && first.constant && free !== null && <Button
                variant="ghost"
                className={`core-sampler__add${library.waits === free ? ' is-drop-target' : ''}`}
                onClick={() => library.press(free)}
                onDragOver={(event) => {
                    if (!carries(event)) return;
                    event.preventDefault();
                    event.stopPropagation();
                }}
                onDrop={(event) => {
                    const sound = soundLetGo(event.dataTransfer);
                    if (!sound) return;
                    event.preventDefault();
                    event.stopPropagation();
                    take(free, sound);
                }}
                title="Another sample, played by the keys nearest its root"
            >
                + Add a zone…
            </Button>}
            {children}
        </div></NodeFold>}
    </div>;
}
