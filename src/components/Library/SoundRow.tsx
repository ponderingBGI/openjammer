/** One sound of the library: its wave, its name, how long it is. A press plays it. */

import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Hint, IconWarning, Input, ListRow } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { heardOf, keptInfo, readySound, useHearing } from '../../core/audition';
import type { CoreSession } from '../../core/CoreSession';
import { constantOf, inUse, placesOf, shownName, wordsOf, type CoreLibraryRow } from '../../core/coreLibrary';
import type { Shape } from '../../core/coreSamples';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { everyFrame } from '../../motion/spring';
import { formatSampleDuration } from '../../utils/audioMetadata';
import { wavePath } from '../Nodes/drawn/pads';

const WAVE = { x: 0, y: 0, width: 72, height: 24 };

interface SoundRowProps {
    session: CoreSession;
    row: CoreLibraryRow;
    current: boolean;
    naming: boolean;
    /** Said in place of its length: why it stays. */
    said: string | null;
    onPress: (row: CoreLibraryRow) => void;
    onName: (row: CoreLibraryRow) => void;
    /** What was typed, or null when it stays as it was. */
    onNamed: (row: CoreLibraryRow, words: string | null) => void;
}

export const SoundRow = memo(function SoundRow({ session, row, current, naming, said, onPress, onName, onNamed }: SoundRowProps) {
    const { item, blob } = row;
    const missing = blob.where === 'missing';
    const ref = useRef<HTMLDivElement>(null);
    const [shape, setShape] = useState<Shape | null>(null);
    const heard = useHearing((state) => state.hash === blob.hash);

    // Read once it comes into sight.
    useEffect(() => {
        if (missing) return;
        let alive = true;
        const read = () => void keptInfo(session, blob.hash).then((info) => { if (alive && info) setShape(info.shape); });
        const sight = new IntersectionObserver((entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            sight.disconnect();
            read();
        });
        sight.observe(ref.current!);
        return () => {
            alive = false;
            sight.disconnect();
        };
    }, [session, blob.hash, missing]);

    const hint = missing ? HINTS.libraryMissing : inUse(blob) ? { ...HINTS.librarySound, hint: placesOf(blob) } : HINTS.librarySound;
    return <ListRow
        ref={ref}
        role="option"
        tabIndex={current ? 0 : -1}
        selected={current}
        className={`sound-row${missing ? ' is-missing' : ''}${heard ? ' is-heard' : ''}`}
        data-sound={blob.hash}
        aria-label={naming ? undefined : shownName(item)}
        draggable={!naming && !missing}
        onPointerEnter={() => { if (!missing) void readySound(session, blob.hash); }}
        onClick={() => { if (!naming) onPress(row); }}
        onDragStart={(event) => {
            const constant = constantOf(row);
            event.dataTransfer.setData(BLOB_DRAG_TYPE, constant);
            event.dataTransfer.setData('text/plain', shownName(item));
            event.dataTransfer.effectAllowed = 'copy';
        }}
    >
        {/* On the wave only: a bubble under the whole row would cover the next one as the keys walk along. */}
        <Hint {...hint} describe={false}><span className="sound-row__wave"><svg viewBox={`0 0 ${WAVE.width} ${WAVE.height}`} width={WAVE.width} height={WAVE.height} aria-hidden="true">
            {shape && <path d={wavePath(shape.peaks, WAVE, 0, 1)} />}
            {shape && heard && <HeardPart d={wavePath(shape.peaks, WAVE, 0, 1)} />}
        </svg></span></Hint>
        {naming
            ? <NameField words={wordsOf(item)} onDone={(words) => onNamed(row, words)} />
            : <span className="sound-row__name" onDoubleClick={() => onName(row)}>{shownName(item)}</span>}
        {!naming && <span className={`sound-row__length${said ? ' is-said' : ''}`} role={said ? 'status' : undefined}>
            {said ?? (missing ? <IconWarning size={14} /> : shape || item.duration ? formatSampleDuration(shape?.seconds ?? item.duration) : null)}
        </span>}
    </ListRow>;
});

/** As much of the wave as has been heard, drawn past React on every frame. */
function HeardPart({ d }: { d: string }) {
    const ref = useRef<SVGPathElement>(null);
    useEffect(() => everyFrame(() => {
        if (ref.current) ref.current.style.clipPath = `inset(0 ${((1 - heardOf()) * 100).toFixed(1)}% 0 0)`;
        return false;
    }), []);
    return <path ref={ref} className="sound-row__heard" d={d} style={{ clipPath: 'inset(0 100% 0 0)' }} />;
}

function NameField({ words, onDone }: { words: string; onDone: (words: string | null) => void }) {
    const [typed, setTyped] = useState(words);
    const done = useRef(false);
    const end = (said: string | null) => {
        if (done.current) return;
        done.current = true;
        onDone(said);
    };
    return <Input
        autoFocus
        className="sound-row__field"
        aria-label="Name and #tags"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onFocus={(event) => {
            // The name is chosen, its tags are not.
            const tags = words.search(/\s#/);
            event.target.setSelectionRange(0, tags < 0 ? words.length : tags);
        }}
        onBlur={() => end(typed)}
        onKeyDown={(event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.key === 'Enter') end(typed);
            if (event.key === 'Escape') end(null);
        }}
    />;
}
