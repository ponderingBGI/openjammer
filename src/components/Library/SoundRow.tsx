/** One sound of the shelf: its wave, its name, its tempo and how long it is. A press plays it. */

import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Hint, IconWarning, ListRow } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { heardOf, isShort, keptInfo, readyFile, readySound, useHearing } from '../../core/audition';
import type { CoreSession } from '../../core/CoreSession';
import { inUse, placesOf } from '../../core/coreLibrary';
import { lacksTempo, tempoInSight, waveInSight } from '../../folders/waves';
import { everyFrame } from '../../motion/spring';
import { fileOfSound } from '../../store/folderStore';
import { formatClock, formatSampleDuration } from '../../utils/audioMetadata';
import { wavePath } from '../Nodes/drawn/pads';
import { heardAs, type ShelfRow } from './shelf';

const WAVE = { x: 0, y: 0, width: 72, height: 24 };
/** A sound this long is judged by its middle too: a press along its wave starts there. In seconds. */
const LONG = 10;

interface SoundRowProps {
    session: CoreSession;
    row: ShelfRow;
    current: boolean;
    chosen: boolean;
    /** Said in place of its length: why it stays, or why it is not heard. */
    said: string | null;
    style: CSSProperties;
    /** `part`: how far along the wave of a long sound the press was, 0 to 1. */
    onPress: (row: ShelfRow, event: MouseEvent, part?: number) => void;
    onUse: (row: ShelfRow) => void;
    onHold: (row: ShelfRow, transfer: DataTransfer) => void;
}

export const SoundRow = memo(function SoundRow({ session, row, current, chosen, said, style, onPress, onUse, onHold }: SoundRowProps) {
    const { kept, file } = row;
    const missing = kept?.blob.where === 'missing';
    const hash = missing ? undefined : kept?.blob.hash;
    const ref = useRef<HTMLDivElement>(null);
    const wave = useRef<HTMLSpanElement>(null);
    const [shape, setShape] = useState<{ peaks: readonly number[]; seconds?: number } | null>(null);
    const heard = useHearing((state) => state.id === heardAs(row));
    const folder = file?.folder;
    const sound = file?.sound;
    const drawn = shape !== null;

    // Read once it comes into sight; a file is read once it rests there, or is heard.
    useEffect(() => {
        if (drawn || (!hash && !sound)) return;
        return whileInSight(ref.current!, (inSight) => {
            const read = hash ? keptInfo(session, hash).then((info) => info?.shape) : waveInSight(folder!, sound!, inSight, heard).then((peaks) => peaks && { peaks });
            void read.then((found) => { if (found && inSight()) setShape(found); });
        });
    }, [session, hash, folder, sound, drawn, heard]);
    useEffect(() => (folder && sound && lacksTempo(sound) ? whileInSight(ref.current!, (inSight) => void tempoInSight(folder, sound, inSight)) : undefined), [folder, sound]);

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

    const hint = missing ? HINTS.libraryMissing : kept && inUse(kept.blob) ? { ...HINTS.librarySound, hint: placesOf(kept.blob) } : HINTS.librarySound;
    return <ListRow
        ref={ref}
        role="option"
        tabIndex={current ? 0 : -1}
        selected={chosen}
        className={`sound-row${missing ? ' is-missing' : ''}${heard ? ' is-heard' : ''}`}
        style={style}
        data-sound={row.id}
        aria-label={row.artist ? `${row.name}, ${row.artist}` : row.name}
        draggable={!missing}
        onPointerEnter={() => { if (!missing) ready(); }}
        onClick={(event) => onPress(row, event, partOf(event))}
        onDoubleClick={() => onUse(row)}
        onDragStart={(event) => onHold(row, event.dataTransfer)}
    >
        {/* On the wave only: a bubble under the whole row would cover the next one as the keys walk along. */}
        <Hint {...hint} describe={false}><span ref={wave} className="sound-row__wave"><svg viewBox={`0 0 ${WAVE.width} ${WAVE.height}`} width={WAVE.width} height={WAVE.height} aria-hidden="true">
            {shape ? <path d={wavePath(shape.peaks, WAVE, 0, 1)} /> : !missing && <path d={`M0 11.4H${WAVE.width}V12.6H0Z`} />}
            {shape && heard && <HeardPart d={wavePath(shape.peaks, WAVE, 0, 1)} />}
        </svg></span></Hint>
        <span className="sound-row__name">{row.name}{row.artist && <span className="sound-row__artist">{row.artist}</span>}</span>
        {said
            ? <span className="sound-row__said" role="status">{said}</span>
            : missing ? <span className="sound-row__said"><IconWarning size={14} /></span>
                : <>
                    {row.bpm && <span className="sound-row__tempo" aria-label={`${Math.round(row.bpm)} BPM`}>{Math.round(row.bpm)}</span>}
                    <span className="sound-row__length">{seconds ? (seconds < 60 ? formatSampleDuration(seconds) : formatClock(seconds)) : null}</span>
                </>}
    </ListRow>;
});

/** Begin something each time an element comes into sight; `inSight` says whether it is there still. */
function whileInSight(element: Element, begin: (inSight: () => boolean) => void): () => void {
    let turn = 0;
    const sight = new IntersectionObserver((entries) => {
        const mine = ++turn;
        if (entries.at(-1)!.isIntersecting) begin(() => mine === turn);
    });
    sight.observe(element);
    return () => {
        turn++;
        sight.disconnect();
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
