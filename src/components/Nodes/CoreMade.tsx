/**
 * What a workflow made that is no picture, in its card's frame: a video that
 * plays, without its sound, while it is pointed at or focused; the shape of a
 * sound; a text; or a mark for any other file. All of it goes on by wire: the
 * frame only shows it.
 */

import { useEffect, useRef, useState } from 'react';
import type { CoreSession } from '../../core/CoreSession';
import { useCoreRuntime } from '../../core/coreRuntime';
import { jobsOf } from '../../core/coreJobs';
import { pagePlays } from '../../core/pageMedia';
import { readWav, shapeOf, type Shape } from '../../core/coreSamples';
import { heldFile, mediaType, resultBytes } from '../../core/madeFiles';
import { useCoreValue } from '../../core/useCoreValue';
import { unquoteText, type WorkflowHolds } from '../../core/protocol';
import { FILE_GLYPH } from './corePictureGlyphs';
import './CoreMade.css';

/** The hash of what an output holds: read when the card comes, after each job of its node, and when the patch is read again. */
function useHeldFile(session: CoreSession | null, node: string, port: string): string | null {
    const [hash, setHash] = useState<string | null>(null);
    useEffect(() => {
        if (!session) return undefined;
        let live = true;
        const ask = () => void heldFile(session, `${node}.${port}`).then((held) => {
            if (live) setHash(held);
        });
        ask();
        const offs = [jobsOf(session).onEnd((ended) => ended === node && ask()), session.on('loaded', ask)];
        return () => {
            live = false;
            offs.forEach((off) => off());
        };
    }, [session, node, port]);
    return hash;
}

/** A result's bytes made into something to show; null until it is, and when it cannot be. */
function useRead<T>(session: CoreSession | null, hash: string | null, read: (bytes: Uint8Array) => { shown: T; drop?: () => void } | null): T | null {
    const [found, setFound] = useState<{ hash: string; shown: T } | null>(null);
    useEffect(() => {
        if (!session || !hash) return undefined;
        let live = true;
        let drop: (() => void) | undefined;
        void resultBytes(session, hash, () => live).then((bytes) => {
            const made = live && bytes ? read(bytes) : null;
            if (!made) return;
            drop = made.drop;
            setFound({ hash, shown: made.shown });
        });
        return () => {
            live = false;
            drop?.();
        };
    }, [session, hash, read]);
    return found && found.hash === hash ? found.shown : null;
}

const asUrl = (bytes: Uint8Array) => {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType(bytes) }));
    return { shown: { url, still: mediaType(bytes).startsWith('image/') }, drop: () => URL.revokeObjectURL(url) };
};

const asShape = (bytes: Uint8Array) => {
    const wav = readWav(bytes);
    return typeof wav === 'string' ? null : { shown: shapeOf(wav, 96) };
};

function Video({ hash, label, onRatio }: { hash: string; label: string; onRatio: (ratio: number) => void }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const video = useRef<HTMLVideoElement>(null);
    const made = useRead(session, hash, asUrl);
    const [refused, setRefused] = useState<string | null>(null);
    const [plays, setPlays] = useState<boolean | null>(null);
    useEffect(() => void pagePlays().then(setPlays), []);
    // This web view does not play the format: the file is there all the same.
    if (refused === hash) return <OtherFile label={label} />;
    if (!made) return null;
    if (made.still) return <img className="core-made__video" src={made.url} alt={label} draggable={false} onLoad={(event) => onRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)} />;
    if (plays === null) return null;
    if (!plays) return <OtherFile label={label} />;
    const play = () => void video.current?.play().catch(() => undefined);
    const rest = () => video.current?.pause();
    return <video
        ref={video}
        className="core-made__video"
        src={made.url}
        aria-label={label}
        muted
        loop
        playsInline
        tabIndex={0}
        onLoadedMetadata={(event) => onRatio(event.currentTarget.videoWidth / event.currentTarget.videoHeight)}
        onError={() => setRefused(hash)}
        onPointerEnter={play}
        onPointerLeave={rest}
        onFocus={play}
        onBlur={rest}
    />;
}

/** The shape of a sound, as bars around its middle line. */
function Sound({ shape, label }: { shape: Shape; label: string }) {
    const bars = shape.peaks.map((peak, at) => {
        const half = Math.max(0.5, peak * 22);
        return `M${at * 4 + 2} ${24 - half}v${2 * half}`;
    });
    return <svg className="core-made__sound" viewBox={`0 0 ${shape.peaks.length * 4} 48`} preserveAspectRatio="none" role="img" aria-label={`${label}, ${Math.round(shape.seconds)} s`}>
        <path d={bars.join('')} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>;
}

const OtherFile = ({ label }: { label: string }) => <span className="core-made__file" role="img" aria-label={label}>{FILE_GLYPH}</span>;

/** How wide the frame is for its height, for what has no shape of its own. */
export const FLAT = 2;

/**
 * What the output `node.port` holds, or `empty` when it holds nothing yet.
 * `onRatio` hears the shape of a video once it is known.
 */
export function CoreMade({ node, port, holds, label, empty, onRatio }: { node: string; port: string; holds: WorkflowHolds; label: string; empty: React.ReactNode; onRatio: (ratio: number) => void }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const isText = holds === 'text';
    const said = useCoreValue(isText ? `${node}.${port}` : null);
    const hash = useHeldFile(isText ? null : session, node, port);
    const shape = useRead(session, holds === 'sound' ? hash : null, asShape);
    if (isText) {
        const words = said === undefined ? '' : unquoteText(said);
        // Its words are read and chosen here: a drag over them moves no card.
        return words ? <p className="core-made__text" tabIndex={0} aria-label={label} onWheel={(event) => event.stopPropagation()}>{words}</p> : empty;
    }
    if (!hash) return empty;
    if (holds === 'video') return <Video hash={hash} label={label} onRatio={onRatio} />;
    if (holds === 'sound') return shape && <Sound shape={shape} label={label} />;
    return <OtherFile label={label} />;
}
