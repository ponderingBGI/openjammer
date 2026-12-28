/** One sound of the shelf: its wave, its name, its tempo and how long it is. A press plays it. A song on the web has a line for its wave, which fills as it is kept, and says how good its file is. */

import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Hint, IconButton, IconDownload, IconWarning, ListRow } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { heardOf, isShort, keptInfo, readyFile, readySound, useHearing } from '../../core/audition';
import type { CoreSession } from '../../core/CoreSession';
import { inUse, placesOf } from '../../core/coreLibrary';
import { lacksHearing, listenInSight, waveInSight } from '../../folders/waves';
import { everyFrame } from '../../motion/spring';
import { useSongsComing } from '../../songs/keepSong';
import { mayNot } from '../../songs/licence';
import { fileOfSound } from '../../store/folderStore';
import { formatClock, formatSampleDuration } from '../../utils/audioMetadata';
import { wavePath } from '../Nodes/drawn/pads';
import { heardAs, type ShelfRow } from './shelf';
import './CoreLibraryPanel.css';

const WAVE = { x: 0, y: 0, width: 72, height: 24 };
/** The line in place of a wave that is not known. */
const FLAT = `M0 11.4H${WAVE.width}V12.6H0Z`;
/** A sound this long is judged by its middle too: a press along its wave starts there. In seconds. */
const LONG = 10;

/** Into the card that waits. */
const INTO = <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M8 2v7.5M4.8 6.6 8 9.8l3.2-3.2M2.5 10v3.5h11V10" /></svg>;

interface SoundRowProps {
    /** What the keys that walk in a field above it know it by. */
    id?: string;
    session: CoreSession;
    row: ShelfRow;
    current: boolean;
    chosen: boolean;
    /** The name of a card that waits for a sound, on the row it would get. */
    into: string | null;
    /** Said in place of its length: why it stays, or why it is not heard. */
    said: string | null;
    style?: CSSProperties;
    /** `part`: how far along the wave of a long sound the press was, 0 to 1. */
    onPress: (row: ShelfRow, event: MouseEvent, part?: number) => void;
    onUse: (row: ShelfRow) => void;
    onHold: (row: ShelfRow, transfer: DataTransfer) => void;
    /** Keep a song that is on the web. */
    onKeep: (row: ShelfRow) => void;
}

export const SoundRow = memo(function SoundRow({ id, session, row, current, chosen, into, said, style, onPress, onUse, onHold, onKeep }: SoundRowProps) {
    const { kept, file, web, licence, lacks } = row;
    const missing = kept?.blob.where === 'missing';
    const hash = missing ? undefined : kept?.blob.hash;
    const ref = useRef<HTMLDivElement>(null);
    const wave = useRef<HTMLSpanElement>(null);
    const [shape, setShape] = useState<{ peaks: readonly number[]; seconds?: number } | null>(null);
    const heard = useHearing((state) => state.id === heardAs(row));
    const folder = file?.folder;
    const sound = file?.sound;
    const drawn = shape !== null;
    /** How much of a song that is being kept is here. */
    const here = useSongsComing((coming) => (web ? coming[web.from] : undefined));

    // Read once it comes into sight; a file is read once it rests there, or is heard.
    useEffect(() => {
        if (drawn || (!hash && !sound)) return;
        return whileInSight(ref.current!, (inSight) => {
            const read = hash ? keptInfo(session, hash).then((info) => info?.shape) : waveInSight(folder!, sound!, inSight, heard).then((peaks) => peaks && { peaks });
            void read.then((found) => { if (found && inSight()) setShape(found); });
        });
    }, [session, hash, folder, sound, drawn, heard]);
    useEffect(() => (folder && sound && lacksHearing(sound) ? whileInSight(ref.current!, (inSight) => void listenInSight(folder, sound, inSight)) : undefined), [folder, sound]);

    const seconds = row.seconds ?? shape?.seconds;
    const ready = () => {
        if (hash) {
            if (isShort({ seconds, size: kept!.blob.size })) void readySound(session, hash);
        } else if (file && isShort(file.sound)) void readyFile(row.id, () => fileOfSound(file.folder, file.sound.path, false));
    };
    const partOf = (event: MouseEvent) => {
        const box = wave.current!.getBoundingClientRect();
        return seconds && seconds > LONG && box.width && event.clientX <= box.right ? Math.max(0, (event.clientX - box.left) / box.width) : undefined;
    };

    const d = shape ? wavePath(shape.peaks, WAVE, 0, 1) : FLAT;
    const not = licence && mayNot(licence);
    const hint = missing ? HINTS.soundMissing : web ? HINTS.freeSong : lacks ? HINTS.songLacking : kept && inUse(kept.blob) ? { ...HINTS.librarySound, hint: placesOf(kept.blob) } : HINTS.librarySound;
    return <ListRow
        ref={ref}
        id={id}
        role="option"
        tabIndex={current ? 0 : -1}
        selected={chosen}
        className={`sound-row${missing ? ' is-missing' : ''}${lacks ? ' is-lacking' : ''}${heard ? ' is-heard' : ''}`}
        style={style}
        data-sound={row.id}
        aria-label={row.artist ? `${row.name}, ${row.artist}` : row.name}
        draggable={!missing && !lacks}
        onPointerEnter={() => { if (!missing) ready(); }}
        onClick={(event) => onPress(row, event, partOf(event))}
        onDoubleClick={() => onUse(row)}
        onDragStart={(event) => onHold(row, event.dataTransfer)}
    >
        {/* On the wave only: a bubble under the whole row would cover the next one as the keys walk along. */}
        <Hint {...hint} describe={false}><span ref={wave} className="sound-row__wave"><svg viewBox={`0 0 ${WAVE.width} ${WAVE.height}`} width={WAVE.width} height={WAVE.height} aria-hidden="true">
            {!missing && <path d={d} />}
            {here !== undefined && <path className="sound-row__heard" d={FLAT} style={{ clipPath: `inset(0 ${(1 - here) * 100}% 0 0)` }} />}
            {(shape || web) && heard && here === undefined && <HeardPart d={d} />}
        </svg></span></Hint>
        {row.artist || web
            ? <span className="sound-row__name is-two"><span className="sound-row__title">{row.name}</span><span className="sound-row__under"><span className="sound-row__by">{row.artist}</span>{not && <span className="sound-row__not">{not}</span>}</span></span>
            : <span className="sound-row__name">{row.name}</span>}
        {said
            ? <span className="sound-row__said" role="status">{said}</span>
            : missing ? <span className="sound-row__said"><IconWarning size={14} /></span>
                : <>
                    {lacks?.times && <span className="sound-row__tempo" aria-label={`Heard ${lacks.times} times`}>{lacks.times}×</span>}
                    {web && web.grade !== 'MP3' && <span className="sound-row__tempo">{web.grade}</span>}
                    {row.bpm && <span className="sound-row__tempo" aria-label={`${Math.round(row.bpm)} BPM`}>{Math.round(row.bpm)}</span>}
                    {row.key && <span className="sound-row__key">{row.key}</span>}
                    <span className="sound-row__length">{seconds ? (seconds < 60 ? formatSampleDuration(seconds) : formatClock(seconds)) : null}</span>
                    {into && <IconButton className="sound-row__into" tabIndex={-1} label={`Into ${into}`} icon={INTO} onClick={(event) => {
                        event.stopPropagation();
                        onUse(row);
                    }} />}
                    {web && <IconButton className="sound-row__keep" tabIndex={-1} label={`Keep ${row.name}`} hint={HINTS.freeSongKeep} disabled={here !== undefined} icon={<IconDownload size={15} />} onClick={(event) => { event.stopPropagation(); onKeep(row); }} onDoubleClick={(event) => event.stopPropagation()} />}
                </>}
    </ListRow>;
});

type SightListener = (visible: boolean) => void;
let sharedSightObserver: IntersectionObserver | null = null;
const sightListeners = new Map<Element, Set<SightListener>>();
const sightVisible = new WeakSet<Element>();

function getSharedSightObserver(): IntersectionObserver {
    if (!sharedSightObserver) {
        sharedSightObserver = new IntersectionObserver((entries) => {
            // Multiple entries for the same element in one batch: latest wins.
            const latest = new Map<Element, boolean>();
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i]!;
                latest.set(entry.target, entry.isIntersecting);
            }
            for (const [target, visible] of latest) {
                if (visible) sightVisible.add(target);
                else sightVisible.delete(target);
                const listeners = sightListeners.get(target);
                if (!listeners) continue;
                for (const notify of listeners) notify(visible);
            }
        });
    }
    return sharedSightObserver;
}

/** Begin something each time an element comes into sight; `inSight` says whether it is there still. */
function whileInSight(element: Element, begin: (inSight: () => boolean) => void): () => void {
    let turn = 0;
    const notify: SightListener = (visible) => {
        const mine = ++turn;
        if (visible) begin(() => mine === turn);
    };
    let set = sightListeners.get(element);
    if (!set) {
        set = new Set();
        sightListeners.set(element, set);
        getSharedSightObserver().observe(element);
    } else if (sightVisible.has(element)) {
        const mine = ++turn;
        begin(() => mine === turn);
    }
    set.add(notify);
    return () => {
        turn++;
        const current = sightListeners.get(element);
        if (!current) return;
        current.delete(notify);
        if (current.size === 0) {
            sightListeners.delete(element);
            sightVisible.delete(element);
            sharedSightObserver?.unobserve(element);
        }
    };
}

/** As much of the wave as has been heard, drawn past React on every frame. */
function HeardPart({ d }: { d: string }) {
    const ref = useRef<SVGPathElement>(null);
    useEffect(() => everyFrame(() => {
        if (ref.current) ref.current.style.clipPath = `inset(0 ${((1 - heardOf()) * 100).toFixed(1)}% 0 0)`;
        return false;
    }), []);
    return <path ref={ref} className="sound-row__heard" d={d} style={{ clipPath: 'inset(0 100% 0 0)' }} />;
}
