/**
 * A Photo node's face (`picture.file`): only the picture, in the Picture
 * card's frame, with its output sockets on the frame's edge. Empty, the frame
 * shows the picture glyph. A photo dropped on it, pasted while it has focus,
 * or chosen with a click (Enter or Space) takes the file's place. What the
 * engine said of the file (`said`: "JPEG 6000x4000, turned upright") is the
 * hover hint; a file it cannot read tints the frame, with its words on hover.
 */

import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Hint } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { useCorePicture, useOnScreen } from '../../core/useCorePicture';
import { claimFailures } from '../../core/corePictures';
import { replacePhoto } from '../../core/corePhotos';
import { PHOTO_ACCEPT, PHOTO_FILE, PHOTO_PICTURE, PHOTO_SAID, photoFiles } from '../../core/pictureRefs';
import { unquoteText } from '../../core/protocol';
import { HINTS } from '../../hints';
import { PictureCanvas } from './CorePicture';
import './CorePictureCard.css';

/** The longest side a photo's frame asks for: 176 px at twice the pixels. */
const PHOTO_SIDE = 352;

const EMPTY_GLYPH = <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-photo-empty-glyph>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <circle cx="15.5" cy="9.5" r="1.8" />
    <path d="M3.5 17l5-5.2 4 4 2.4-2.3 5.6 5.3" />
</svg>;

/** What a `said` that says the file could not be read starts with (`picture_file.rs`). */
const CANNOT = 'cannot read it';

export const CorePhotoCard = memo(function CorePhotoCard({ node, sockets }: { node: GraphNode; sockets?: ReactNode }) {
    const binding = useCoreRuntime((state) => state.binding);
    const box = useRef<HTMLDivElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const visible = useOnScreen(box);
    const { state, feed } = useCorePicture(`${node.id}.${PHOTO_PICTURE}`, { side: PHOTO_SIDE, node: node.id, visible });
    // A text output's value comes quoted, as a patch writes it.
    const said = unquoteText(useCoreValue(`${node.id}.${PHOTO_SAID}`) ?? '');
    const file = String((node.data as Record<string, unknown>)[PHOTO_FILE] ?? '');
    // A file being sent, or why the last one chosen was not taken, with the file the node held when it was
    // chosen: once that changes (an undo, another page), what was said of the attempt is no longer the photo's.
    const [sending, setSending] = useState<{ why: string | null; on: string } | null>(null);
    const attempts = useRef(0);
    const [over, setOver] = useState(false);
    // The frame says what the file could not be: no toast.
    useEffect(() => claimFailures(node.id), [node.id]);
    // The engine reads a file beside the patch, and says so in `said`: then the picture is there.
    useEffect(() => {
        void feed?.refresh();
    }, [feed, said, file]);
    const attempt = sending && sending.on === file ? sending : null;
    const failed = said.startsWith(CANNOT) ? said : attempt?.why ?? null;
    // Being read: sent, or named and not yet said of.
    const reading = (sending !== null && sending.why === null) || (Boolean(file) && !said && !state.picture);
    const take = (files: File[]) => {
        const first = files[0];
        if (!binding || !first) return;
        // Only the newest file chosen says what came of it: an older one finishing late changes nothing.
        const mine = ++attempts.current;
        const settle = (why: string | null) => {
            if (mine === attempts.current) setSending(why === null ? null : { why, on: file });
        };
        setSending({ why: null, on: file });
        void replacePhoto(binding, node.id, first).then(
            (outcome) => {
                if (outcome.ok) settle(null);
                else if (!outcome.stale) settle(outcome.why);
            },
            // Thrown (no hashing on the page, the engine gone): not sent, and said so, not read for ever.
            () => settle('the photo could not be sent'),
        );
    };
    const picture = state.picture;
    const ratio = picture ? Math.max(1, Math.min(2, picture.width / picture.height)) : 1;
    const hint = failed ?? (said.trim() || (picture ? HINTS.photoReplace.hint : HINTS.photoEmpty.hint));
    const explain = failed ? HINTS.pictureRefFailed.explain : picture ? HINTS.photoReplace.explain : HINTS.photoEmpty.explain;
    return <div
        ref={box}
        className={`core-photo-card${over ? ' is-drop-target' : ''}`}
        data-photo-card={node.id}
        data-photo-state={failed ? 'failed' : reading ? 'reading' : picture ? 'done' : 'empty'}
        onMouseDown={(event) => event.stopPropagation()}
        onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
            if (!over) setOver(true);
        }}
        onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(event) => {
            setOver(false);
            const files = photoFiles(event.dataTransfer.files);
            // Several, or what is no picture, are the canvas's to open (`dropFiles.ts`).
            if (files.length !== 1 || event.dataTransfer.files.length !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            take(files);
        }}
        onPaste={(event) => {
            const files = photoFiles(event.clipboardData?.files);
            if (!files.length) return;
            event.preventDefault();
            event.stopPropagation();
            take(files);
        }}
    >
        <div className="core-picture-card__row">
            <Hint hint={hint} explain={explain} keys={HINTS.photoEmpty.keys}>
                <button
                    type="button"
                    className="core-picture-card__frame core-photo-card__frame"
                    style={{ aspectRatio: `${ratio}` }}
                    // What the engine said is heard with the name: the hint's description is its explanation.
                    aria-label={`${node.id}: ${failed ?? (said.trim() || (picture ? 'replace the photo' : 'choose a photo'))}`}
                    aria-busy={reading || undefined}
                    data-busy={reading || undefined}
                    data-failed={failed ? true : undefined}
                    onClick={() => picker.current?.click()}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                    }}
                >
                    {picture
                        ? <span className="core-picture-card__picture"><PictureCanvas picture={picture} label={said || node.id} /></span>
                        : <span className="core-picture-card__empty core-photo-card__empty">{EMPTY_GLYPH}</span>}
                    {reading && <span className="core-picture-card__wash" aria-hidden="true" />}
                </button>
            </Hint>
            {sockets && <div className="core-picture-card__sockets" data-picture-sockets>{sockets}</div>}
        </div>
        <input
            ref={picker}
            type="file"
            accept={PHOTO_ACCEPT}
            hidden
            data-photo-picker={node.id}
            onChange={(event) => {
                take(photoFiles(event.target.files));
                event.target.value = '';
            }}
        />
    </div>;
});
