/**
 * A picture the engine holds, drawn: the canvas the Picture card fills, the
 * thumbnail a generic face shows for a picture output, and what a
 * `picture.out` shows of the picture wired into it.
 */

import { memo, useEffect, useRef } from 'react';
import { Hint } from '@openjammer/oj-ui';
import type { CorePicture } from '../../core/corePictures';
import { THUMB_SIDE } from '../../core/corePictures';
import { useCorePicture, useOnScreen } from '../../core/useCorePicture';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_DRIVEN_KEY } from '../../core/projection';
import { splitRef } from '../../core/protocol';
import type { GraphNode } from '../../engine/types';
import { HINTS } from '../../hints';
import { EmptyCue } from './EmptyCue';
import './CorePicture.css';

/** Draw a picture into a canvas of its own pixels; CSS sizes it, keeping its shape. */
export const PictureCanvas = memo(function PictureCanvas({ picture, label, className }: { picture: CorePicture; label: string; className?: string }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const element = canvas.current;
        // A page without a 2D canvas (a test's DOM) shows the frame alone.
        if (!element || typeof ImageData === 'undefined') return;
        const brush = element.getContext('2d');
        if (!brush) return;
        brush.putImageData(new ImageData(new Uint8ClampedArray(picture.rgba), picture.width, picture.height), 0, 0);
    }, [picture]);
    return <canvas
        ref={canvas}
        className={['core-picture__canvas', className].filter(Boolean).join(' ')}
        width={picture.width}
        height={picture.height}
        role="img"
        aria-label={label}
        data-picture-size={`${picture.width}x${picture.height}`}
        style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
    />;
});

/** Whether a node's kind is a job (its picture changes only with its inputs). */
function useIsJob(node: string | undefined): boolean {
    return useCoreRuntime((state) => {
        const session = state.binding?.session;
        const kind = node ? session?.patch.nodes.get(node)?.kind : undefined;
        return kind ? session?.kinds.get(kind)?.clock === 'job' : false;
    });
}

/** How often a picture that nothing says changed is asked for again, while on screen. */
export const PICTURE_POLL_MS = 500;

/** A thumbnail of what a picture output holds (`node.port`), for the outputs under a generic face. */
export const PictureThumb = memo(function PictureThumb({ refName }: { refName: string }) {
    const [node] = splitRef(refName);
    const job = useIsJob(node);
    const box = useRef<HTMLSpanElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(refName, { side: THUMB_SIDE, node, job, poll: job ? 0 : PICTURE_POLL_MS, visible });
    return <span ref={box} className="core-picture__thumb-box">
        {state.picture
            ? <PictureCanvas picture={state.picture} label={refName} className="core-picture__thumb" />
            : <span className="core-picture__thumb core-picture__thumb--empty" aria-label={`${refName}: no picture`} />}
    </span>;
});

/** What a `picture.out` shows: the picture wired into it, or an empty frame. */
export function PictureOutPanel({ node }: { node: GraphNode }) {
    const driven = ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const from = driven.picture ?? null;
    const source = from ? splitRef(from)[0] : undefined;
    const job = useIsJob(source);
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(from, { side: THUMB_SIDE, node: source, job, poll: job ? 0 : PICTURE_POLL_MS, visible });
    return <div ref={box} className="core-picture-out" data-picture-out={node.id}>
        {state.picture && from
            ? <Hint hint={from}><PictureCanvas picture={state.picture} label={`${node.id}: ${from}`} /></Hint>
            : <div className="core-picture-out__empty"><EmptyCue glyph="▢" words={HINTS.pictureOut}>No picture</EmptyCue></div>}
    </div>;
}
