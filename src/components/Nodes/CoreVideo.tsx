/**
 * The cards of live video. `video.in` shows the picture as it comes; a press
 * on it holds the frame, another lets it go on. Under it is where it comes
 * from. `video.out` shows what it sends and the name other programs find it by.
 */

import { useRef, useState, type ReactNode } from 'react';
import { DeviceSelect, Hint, StatusPill } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreVideos, videoItems } from '../../core/coreVideos';
import { CORE_DRIVEN_KEY } from '../../core/nodeKeys';
import { splitRef, unquoteText, type KindPort } from '../../core/protocol';
import { useCorePicture, useOnScreen } from '../../core/useCorePicture';
import { useCoreValue } from '../../core/useCoreValue';
import { HINTS } from '../../hints';
import { useGraphStore } from '../../store/graphStore';
import { FedRow, TextRow } from './CoreFace';
import { PictureCanvas } from './CorePicture';
import { EmptyCue } from './EmptyCue';
import { useSocket } from './sockets';
import './CorePictureCard.css';
import './CoreVideo.css';

/** The longest side a card asks for: its width at twice the pixels. */
const VIDEO_SIDE = 448;

/** How often a card looks whether a picture that stands still moves again. */
const VIDEO_POLL_MS = 500;

const CAMERA = <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <rect x="3" y="6.5" width="12.5" height="11" rx="2.5" />
    <path d="M15.5 10.8l5.5-3v8.4l-5.5-3" />
</svg>;

const wiresOf = (node: GraphNode) => ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;

/** Live video coming in. */
export function VideoInPanel({ node, sockets }: { node: GraphNode; sockets?: ReactNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const driven = wiresOf(node);
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(`${node.id}.picture`, { side: VIDEO_SIDE, node: node.id, poll: VIDEO_POLL_MS, visible });
    const said = unquoteText(useCoreValue(`${node.id}.said`) ?? '');
    const { names, away } = useCoreVideos();
    const [open, setOpen] = useState(false);
    const holds = useSocket('live');
    const source = useSocket('from');
    const liveNow = useCoreValue(driven.live ?? null);
    const held = driven.live ? Number(liveNow ?? 0) < 0.5 : Number(data.live ?? 1) < 0.5;
    const from = typeof data.from === 'string' ? data.from : '';
    const page = inWebCore();
    const picture = state.holds === 'picture' ? state.picture : null;
    return <div ref={box} className="core-video" data-core-live-panel="video.in" onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-video__row">
            {holds && <div className="core-video__input">{holds}</div>}
            {picture
                ? <Hint {...(held ? HINTS.videoHeld : HINTS.videoHold)}>
                    <button
                        type="button"
                        className="core-video__frame"
                        aria-pressed={held}
                        aria-label={`${node.id}: hold the frame`}
                        disabled={Boolean(driven.live)}
                        onClick={() => updateNodeData<NodeData>(node.id, { live: held ? 1 : 0 })}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                        }}
                    >
                        <PictureCanvas picture={picture} label={said || node.id} />
                        {held && <span className="core-video__held"><StatusPill status="warn">Held</StatusPill></span>}
                    </button>
                </Hint>
                : <div className="core-video__frame"><EmptyCue glyph={CAMERA} words={page ? HINTS.videoPage : { ...HINTS.videoNone, hint: away || said || HINTS.videoNone.hint }}>No video</EmptyCue></div>}
            {sockets && <div className="core-picture-card__sockets">{sockets}</div>}
        </div>
        {!page && <div className="core-video__row">
            {source}
            <Hint {...HINTS.videoFrom} describe={false}><div className="core-video__from"><DeviceSelect
                items={videoItems(names, from)}
                value={from}
                open={open}
                onToggle={() => setOpen((was) => !was)}
                onSelect={(name) => {
                    setOpen(false);
                    if (name !== from) updateNodeData<NodeData>(node.id, { from: name });
                }}
                ariaLabel={`${node.id} comes from`}
                disabled={'from' in driven}
            /></div></Hint>
        </div>}
    </div>;
}

const NAME: KindPort = { name: 'name', type: 'text', flow: 'value' };

/** A picture going out to other programs. */
export function VideoOutPanel({ node, sockets }: { node: GraphNode; sockets?: ReactNode }) {
    const data = node.data as Record<string, unknown>;
    const driven = wiresOf(node);
    const from = driven.picture ?? null;
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(from, { side: VIDEO_SIDE, node: from ? splitRef(from)[0] : undefined, poll: VIDEO_POLL_MS, visible });
    const seen = Number(useCoreValue(`${node.id}.seen`) ?? 0) >= 0.5;
    const said = unquoteText(useCoreValue(`${node.id}.said`) ?? '');
    const socket = useSocket('picture');
    const page = inWebCore();
    return <div ref={box} className="core-video" data-core-live-panel="video.out" onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-video__row">
            {socket && <div className="core-video__input">{socket}</div>}
            <div className="core-video__frame">
                {state.picture && from
                    ? <PictureCanvas picture={state.picture} label={`${node.id}: ${from}`} />
                    : <EmptyCue glyph={CAMERA} words={page ? HINTS.videoPage : HINTS.videoOut}>No picture</EmptyCue>}
                {seen && <span className="core-video__held"><StatusPill status="ok" hint={HINTS.videoSeen}>On air</StatusPill></span>}
            </div>
            {sockets && <div className="core-picture-card__sockets">{sockets}</div>}
        </div>
        {driven.name
            ? <FedRow nodeId={node.id} port={NAME} from={driven.name} />
            : <TextRow node={node} port={NAME} value={typeof data.name === 'string' ? data.name : 'Openjammer'} hint={HINTS.videoName} />}
        {said && !seen && <p className="core-play__note core-play__note--problem" role="alert">{said}</p>}
    </div>;
}
