/**
 * The Sampler card on the core: the old Sampler face and its key map
 * (Sampler Visual), drawn on an `audio.sampler` node.
 *
 * - **The slot is zone 1.** The same clip card the old card was
 *   (`WaveformView`: the trace, the name, the length), dragged out onto the
 *   canvas, a track or another sampler as the bytes it names, and a well for a
 *   sound file, a library row or a take dropped on it. A file goes to the
 *   engine as a blob (`loadBlob`); a library row is chosen from what the
 *   engine keeps (`blobs`) and named by its hash: nothing is copied.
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
 *   on the card. The rest of the card is then in its fold, without what does
 *   nothing for a pad. An input with a cable is always there.
 * - **The dials** are gain (`level`) and the envelope, as the old card's.
 *
 * Every change is an edit of the patch, one step of undo, as on any face.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button, Callout, Hint, IconButton, IconClose, Input, Knob, List, ListRow, Menu, MenuItem, NodeFold, ValueScrubber, WaveformView } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import type { GraphNode, NodeData } from '../../engine/types';
import { parseBlobRef } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { loadBlob, sampleInfoOf, sampleProblem, SOUND_ACCEPT, soundLetGo, type SampleInfo, type SampleLoad, type SoundLetGo } from '../../core/coreSamples';
import { asSample } from '../../core/playerSongs';
import { fileOf, libraryRows, loadOnNode, syncCoreLibrary, type CoreLibraryRow } from '../../core/coreLibrary';
import { AS_PADS, keepOnPad, speakerFor } from '../../core/keepHeard';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { freePad, freeZone, listedZones, padsOf, rootPort, zoneForKey, zonePort, zonesOf, type Zone } from '../../core/coreSampler';
import { useHeld, notesSourceOf } from '../../core/useHeldKeys';
import { useLibraryStore } from '../../store/libraryStore';
import { useGraphStore } from '../../store/graphStore';
import { carriesFiles } from '../../utils/droppedFiles';
import { useScrollCapture, type ScrollData } from '../../hooks/useScrollCapture';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { isBlackKey, noteLabel } from '../controls/noteNames';
import { useGestureBracket } from './nodeControls';
import { PortDial } from './PortDial';
import { SamplePads } from './drawn/SamplePads';
import './SamplerNode.css';
import './CoreSamplerPanel.css';

const carries = (event: DragEvent) => carriesFiles(event.dataTransfer) || event.dataTransfer.types.includes(BLOB_DRAG_TYPE);

/**
 * Loading into a zone: a file, a library row, or nothing (taking it out).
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
        void asSample(binding.session, named).then((read) => still() && binding.setInput(node.id, zonePort(n), read, 'Load sample', keyed(n, root)))
            .then((ok) => ok && report(n, still)(null), refused(n, still));
    };
    const take = (n: number, what: SoundLetGo, root?: number) => {
        if ('constant' in what) whenKept(what.constant, (named) => constant(n, named, root));
        else void what.file().then((read) => file(n, read, root), () => undefined);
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
    const row = (n: number, chosen: CoreLibraryRow) => {
        if (!binding) return;
        const still = turn(n);
        void loadOnNode(binding, node.id, zonePort(n), chosen).then((ok) => ok && report(n, still)(null), refused(n, still));
    };
    return { loads, file, take, clear, row };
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

/** Choose a sample the project keeps (`blobs`), by name or tag. */
function LibraryChoice({ onChoose, label }: { onChoose: (row: CoreLibraryRow) => void; label: string }) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const items = useLibraryStore((state) => state.items);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [list, setList] = useState<Parameters<typeof libraryRows>[0] | null>(null);
    useEffect(() => {
        if (!open || !session) return;
        let alive = true;
        void session.blobs().then((blobs) => {
            if (!alive || !blobs) return;
            syncCoreLibrary(blobs);
            setList(blobs);
        });
        return () => {
            alive = false;
        };
    }, [open, session]);
    // Samples whose bytes are here and that a sampler reads: WAV files (what the library adds is one).
    // The list scrolls under the wheel; the canvas does not pan.
    const { ref: wheelRef } = useScrollCapture<HTMLDivElement>({ capture: false });
    const rows = useMemo(
        () => (list ? libraryRows(list, items, query).filter((row) => row.blob.where !== 'missing' && /\.wav$/i.test(fileOf(row.blob))) : []),
        [list, items, query],
    );
    return <div className="core-sampler__library">
        <Button variant="ghost" className="core-sampler__library-open" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            {label}
        </Button>
        {open && <div ref={wheelRef} className="core-sampler__library-list" onKeyDown={(event) => event.stopPropagation()}>
            <Input aria-label="Search the library" placeholder="Search the library…" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
                if (event.key === 'Escape') setOpen(false);
            }} />
            {!list
                ? <p className="core-sampler__note" role="status" aria-label="Loading the library">…</p>
                : rows.length === 0
                    ? <p className="core-sampler__note">{query ? 'No match' : 'No samples yet'}{!query && <span className="sr-only"> {HINTS.samplerNoSamples.explain}</span>}</p>
                    : <Menu ariaLabel="Samples in the library" onEscape={() => setOpen(false)}>
                        {rows.map((row) => <MenuItem key={row.blob.hash} label={row.item.fileName} onSelect={() => {
                            setOpen(false);
                            setQuery('');
                            onChoose(row);
                        }} />)}
                    </Menu>}
        </div>}
    </div>;
}

/** The well for zone 1: the old card's slot. */
function MainSlot({ node, zone, info, loader, from }: { node: GraphNode; zone: Zone; info: SampleInfo | undefined; loader: ReturnType<typeof useZoneLoader>; from: string | undefined }) {
    const ref = parseBlobRef(zone.constant);
    const missing = useCoreLive((state) => (ref ? state.missing.get(ref.hash) : undefined));
    const sending = useCoreLive((state) => (ref ? state.sending[ref.hash] : undefined));
    const [over, setOver] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const load = loader.loads[1];
    const shown = info && !missing ? info.shape : null;
    const name = ref?.name || 'sample';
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
            className={`sampler-slot${over ? ' is-drop-target' : ''}${shown ? ' has-sample' : ''}`}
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
                        dropTarget={over}
                        onDragStart={(event) => {
                            event.dataTransfer.setData(BLOB_DRAG_TYPE, zone.constant);
                            event.dataTransfer.effectAllowed = 'copy';
                        }}
                    /></Hint>
                    : <Hint {...(missing ? HINTS.samplerMissing : HINTS.samplerEmpty)} describe={false}><div className="sampler-empty">
                        <Button variant="secondary" className="sampler-load" onClick={() => fileRef.current?.click()}>
                            {missing ? `Supply ${name}…` : ref ? 'Replace…' : 'Load audio…'}
                        </Button>
                        {ref && !missing && <p className="sampler-empty__hint" role="status">{name}…</p>}
                    </div></Hint>}
        </div>
        <input ref={fileRef} type="file" accept={SOUND_ACCEPT} className="sampler-file-input" data-core-blob-input={`${node.id}.zone1`} onChange={(event) => {
            loader.file(1, event.target.files?.[0]);
            event.target.value = '';
        }} />
        {missing && <Callout variant="warning" title="Sample missing" aria-label={`${node.id} sample missing`}>
            {sampleProblem(missing)}
            <Button variant="secondary" className="core-sample__relink" onClick={() => useCoreRelink.getState().show()}>Find missing samples…</Button>
        </Callout>}
        {!from && <div className="sampler-slot-row">
            <RootValue node={node.id} zone={zone} from={(node.data as { coreDriven?: Record<string, string> }).coreDriven?.[rootPort(1)]} label="ROOT" />
            <span className="core-sampler__actions">
                {ref && shown && <Button variant="ghost" onClick={() => fileRef.current?.click()} aria-label={`Replace ${name}`}>Replace…</Button>}
                <LibraryChoice label="Library…" onChoose={(row) => loader.row(1, row)} />
                {ref && <IconButton variant="ghost" className="sampler-clear" label={`Remove ${name}`} title="Remove sample" onClick={() => loader.clear(1)} icon={<IconClose size={14} />} />}
            </span>
        </div>}
        {sending && <p className="core-sample__progress" role="status">Sending {Math.round((100 * sending.sent) / Math.max(1, sending.size))}%</p>}
        {load?.stage === 'refused' && <p className="core-sample__problem" role="alert">{load.reason}</p>}
    </>;
}

/** A zone past the first: its sample, its root, and the way to replace or remove it. */
const ZoneRow = memo(function ZoneRow({ node, zone, pad, loader, from, rootFrom, missing }: { node: string; zone: Zone; pad: boolean; loader: ReturnType<typeof useZoneLoader>; from: string | undefined; rootFrom: string | undefined; missing: boolean }) {
    const [over, setOver] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const ref = parseBlobRef(zone.constant);
    const name = from ? `← ${from}` : ref ? ref.name || `${ref.hash.slice(0, 8)}…` : 'no sample';
    const load = loader.loads[zone.n];
    return <ListRow
        className={`core-sampler__zone${over ? ' is-drop-target' : ''}${missing ? ' is-missing' : ''}`}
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
            {(!pad || missing) && <Button variant="ghost" className="core-sampler__zone-load" aria-label={`Zone ${zone.n}: ${missing ? 'supply' : ref ? 'replace' : 'load'}`} onClick={() => fileRef.current?.click()}>
                {missing ? 'Supply…' : ref ? 'Replace…' : 'Load…'}
            </Button>}
            <IconButton variant="ghost" label={`Remove zone ${zone.n}`} title={`Remove zone ${zone.n}`} onClick={() => loader.clear(zone.n)} icon={<IconClose size={12} />} />
        </>}
    >
        {!pad && <span className="core-sampler__zone-n">{zone.n}</span>}
        <Hint hint={load?.stage === 'refused' ? load.reason : zone.constant || undefined}><span className="core-sampler__zone-name">
            {load && load.stage !== 'done' && load.stage !== 'refused' ? `${load.stage}…` : load?.stage === 'refused' ? 'refused' : name}
        </span></Hint>
        {zone.constant && (!pad || rootFrom) && <RootValue node={node} zone={zone} from={rootFrom} label="" />}
        <input ref={fileRef} type="file" accept={SOUND_ACCEPT} hidden data-core-blob-input={`${node}.${zonePort(zone.n)}`} onChange={(event) => {
            loader.file(zone.n, event.target.files?.[0]);
            event.target.value = '';
        }} />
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

/** The dials of the old card: gain and the envelope. A cable's dial moves with the cable (`PortDial`). */
const DIALS: ReadonlyArray<{ port: string; label: string; min: number; max: number; log?: boolean; fallback: number; format: (v: number) => string }> = [
    { port: 'level', label: 'GAIN', min: 0, max: 4, fallback: 0.8, format: (v) => `${v.toFixed(2)}×` },
    { port: 'attack', label: 'ATTACK', min: 0.001, max: 10, log: true, fallback: 0.005, format: (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`) },
    { port: 'decay', label: 'DECAY', min: 0.001, max: 10, log: true, fallback: 0.08, format: (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`) },
    { port: 'sustain', label: 'SUSTAIN', min: 0, max: 1, fallback: 0.7, format: (v) => `${Math.round(v * 100)}%` },
    { port: 'release', label: 'RELEASE', min: 0.001, max: 10, log: true, fallback: 0.12, format: (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`) },
];

/** What a keyboard's one cable carries. */
const WITH_KEYS: ReadonlySet<string> = new Set(['notes', 'bend', 'pedal']);
/** The dials that change a pad: with its pedal down and its level held, the others do nothing one hears. */
const PAD_DIALS: ReadonlySet<string> = new Set(['level', 'attack']);

function Dial({ node, dial, value, from }: { node: string; dial: (typeof DIALS)[number]; value: number; from: string | undefined }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const gesture = useGestureBracket();
    return <PortDial node={node} port={dial.port} from={from} value={value}>{(dialled, turn) => <Knob
        {...dialled}
        value={Math.max(dial.min, dialled.value)}
        label={dial.label}
        min={dial.min}
        max={dial.max}
        log={dial.log}
        size={40}
        defaultValue={dial.fallback}
        format={dial.format}
        onChange={(next) => {
            if (!Number.isFinite(next)) return;
            if (turn) {
                turn(next);
                return;
            }
            gesture.begin();
            updateNodeData<NodeData>(node, { [dial.port]: next });
        }}
        onCommit={gesture.end}
    />}</PortDial>;
}

/** `audio.sampler`: the old Sampler card, its zones and its key map. */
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
    const freeLoad = free === null ? null : loader.loads[free];
    const addRef = useRef<HTMLInputElement>(null);
    const firstInfo = infos.get(parseBlobRef(first.constant)?.hash ?? '');
    const pads = useMemo(() => padsOf(zones, data.pedal), [zones, data.pedal]);
    const hit = pads.length > 0;
    const newRoot = hit || fresh ? freePad(pads) : undefined;
    const binding = useCoreRuntime((state) => state.binding);
    const speaker = useCoreRuntime((state) => (hit || fresh) && state.binding ? speakerFor(state.binding, node.id) : null);
    const rows = hit ? pads : shownMore;
    const zoneOf = useCallback((key: number) => zoneForKey(zones, key, transpose), [zones, transpose]);
    /** A cable into what is folded is seen where it ends, but for those that come along with the keys; a sample that is missing is asked for. */
    const inUse = Object.keys(driven).some((port) => !WITH_KEYS.has(port)) || zones.some((zone) => missing.has(parseBlobRef(zone.constant)?.hash ?? ''));
    const rest = <>
        {!hit && <MainSlot node={node} zone={first} info={firstInfo} loader={loader} from={driven[zonePort(1)]} />}
        {(first.constant || shownMore.length > 0) && <section className="core-sampler__zones" aria-label={`${node.id} zones`}>
            {rows.length > 0 && <List className={`core-sampler__zone-list${hit ? ' is-pads' : ''}`} aria-label={`${node.id} more zones`}>
                {rows.map((zone) => <ZoneRow
                    key={zone.n}
                    node={node.id}
                    zone={zone}
                    pad={hit}
                    loader={loader}
                    from={driven[zonePort(zone.n)]}
                    rootFrom={driven[rootPort(zone.n)]}
                    missing={Boolean(parseBlobRef(zone.constant) && missing.has(parseBlobRef(zone.constant)!.hash))}
                />)}
            </List>}
            {free !== null && (hit || first.constant) && <>
                <Button
                    variant="ghost"
                    className="core-sampler__add"
                    onClick={() => addRef.current?.click()}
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
                        loader.take(free, sound, newRoot);
                    }}
                    title={hit ? 'Another sound to hit' : 'Another sample, played by the keys nearest its root'}
                >
                    {hit ? '+ Add a pad…' : '+ Add a zone…'}
                </Button>
                {freeLoad?.stage === 'refused'
                    ? <p className="core-sample__problem" role="alert">{freeLoad.reason}</p>
                    : freeLoad && freeLoad.stage !== 'done' && <p className="core-sample__progress" role="status" aria-label={`${freeLoad.name}: ${freeLoad.stage}`}>{freeLoad.stage}…</p>}
                <input ref={addRef} type="file" accept={SOUND_ACCEPT} hidden data-core-blob-input={`${node.id}.${zonePort(free)}`} onChange={(event) => {
                    loader.file(free, event.target.files?.[0], newRoot);
                    event.target.value = '';
                }} />
            </>}
            {!hit && <KeyMap node={node.id} zones={zones} transpose={transpose} notesFrom={notesFrom} />}
        </section>}
        <div className="core-sampler__dials">
            {(hit ? DIALS.filter(({ port }) => PAD_DIALS.has(port) || port in driven) : DIALS).map((dial) => <Dial key={dial.port} node={node.id} dial={dial} value={typeof data[dial.port] === 'number' ? (data[dial.port] as number) : dial.fallback} from={driven[dial.port]} />)}
        </div>
        {children}
    </>;
    return <div className="core-sampler sampler-body" data-core-live-panel="audio.sampler" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    }}>
        {(hit || fresh) && <SamplePads
            node={node.id}
            zones={pads}
            infos={infos}
            transpose={transpose}
            from={driven.notes}
            zoneOf={zoneOf}
            carries={carries}
            onSound={loader.take}
            speaker={free !== null && newRoot !== undefined ? speaker : null}
            onKeep={(what) => (binding ? keepOnPad(binding, node.id, what) : Promise.resolve(false))}
            onNew={(sound) => { if (free !== null) loader.take(free, sound, newRoot); }}
        />}
        {hit || fresh ? <NodeFold shown={inUse}><div className="sampler-body">{rest}</div></NodeFold> : rest}
    </div>;
}
