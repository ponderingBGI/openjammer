/**
 * The Picture card: the face of every generator kind (any kind with a text
 * input `prompt` and a picture output `picture`, `corePictures.ts`).
 *
 * - The picture fills the card and keeps its shape; `said` is its hover hint.
 *   Empty, the frame shows a glyph.
 * - One field for the words and Make. Typing runs nothing; Enter or Make sets
 *   `prompt` (and the shape chosen, in the same step of undo), then presses
 *   (`make <node>`): a worker's job runs only when pressed, and an undo or a
 *   change upstream runs nothing (a kept picture still answers at once). The
 *   edit and the press go out together (the binding's `press`, right behind
 *   the edit), and the press flows on to every generator downstream. When the
 *   picture is for these inputs already (and nothing downstream began), Make
 *   bumps `take` (or `seed`) and presses again, for another take. An engine
 *   from before presses runs a job when its inputs change, so there Make only
 *   edits. Shift+Enter is a new line. Waiting for a press is a resting state:
 *   the last picture stays, slightly dimmed (no text, no mark), Make is the
 *   ready control, and the takes strip rings no take while the inputs are not
 *   those of a take.
 * - Live: a small latch at Make's end (`live <node> on|off`, this machine's
 *   own choice). Latched, its tint says so, and the engine makes a new picture
 *   by itself once the inputs stay still a moment.
 * - While the job runs: a soft wash over the picture and one pill with the
 *   worker's word (`asking`, `making`) beside the seconds, or "Queued" while
 *   it waits for its kind's worker. An engine that runs jobs beside the patch
 *   says all of it in its `job` news (`coreJobs.ts`), and Make becomes Stop
 *   (`cancel <node>`): the last picture stays. An older engine answers
 *   nothing while a job runs and says no news: there "running" is from Make
 *   until the picture comes back, or a `pixels` request that waits
 *   (`corePictureFeed.ts`), with the job's `busy` output watched too, and
 *   there is no Stop.
 * - A failure keeps the last picture and shows a pill of two or three words,
 *   the engine's reason on hover. A generator not allowed yet shows Allow in
 *   Make's place before any press (in the desktop app: the system's own
 *   dialog), or the `oj grant` command to copy elsewhere; nothing is pressed
 *   meanwhile. "Not allowed yet" stays as the engine's backstop (a swap refused).
 * - Shape is three icons; the generator mark in the corner lists the other
 *   generators and swaps the node's kind in place (`kind <id> <kind>`). Where
 *   the kind sends the words and whether it uses a plan is in its hover only.
 * - Everything else the kind takes is under More.
 * - References (`image` .. `image4`): a row of small slots above the words,
 *   each the socket of one input (`CorePictureRefs.tsx`). A photo dropped
 *   anywhere on the card, pasted while it has focus, or chosen with the plus
 *   becomes a Photo node to the left of the card, wired in (`corePhotos.ts`).
 * - Takes: under the picture, what the node made before, from the second
 *   on. One goes back for free, words and all; one dragged out starts anew.
 * - Open in Studio: a small control in the frame's corner, on hover or focus,
 *   shows this generator alone (`Studio/StudioSurface.tsx`).
 *
 * What the card does lives in `usePictureMaker.ts` and its parts in
 * `CorePictureParts.tsx`, shared with Studio: this file is the card's layout.
 */

import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Hint, IconButton, IconInside } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import type { PluginManifest } from '../../engine/manifest';
import { useOnScreen } from '../../core/useCorePicture';
import { generatorKinds, type Generator } from '../../core/corePictures';
import { splitStoreId } from '../../core/coreGroups';
import { PHOTO_ACCEPT, photoFiles } from '../../core/pictureRefs';
import type { Kind, WorkflowHolds } from '../../core/protocol';
import { portWords } from '../../core/portWords';
import { useUiViewStore } from '../../store/uiViewStore';
import { HINTS } from '../../hints';
import { ReferenceSlots, TakesStrip, type SocketProps } from './CorePictureRefs';
import { GeneratorMark, MakeButton, MoreSettings, MoreToggle, PictureStatus, ShapeIcons } from './CorePictureParts';
import { EMPTY_GLYPH, FILE_GLYPH, hasMore, LINK_GLYPH, SOUND_GLYPH, STUDIO_GLYPH, TEXT_GLYPH, VIDEO_GLYPH } from './corePictureGlyphs';
import { usePictureMaker, type PictureMaker } from './usePictureMaker';
import { EmptyCue } from './EmptyCue';
import { setNodeKeys } from './selectedNodeKeys';
import { PictureCanvas } from './CorePicture';
import { BlobRow } from './CoreFace';
import { CoreMade, FLAT } from './CoreMade';
import './CorePictureCard.css';

/** What a frame shows before a workflow made anything, by what it makes. */
const MADE_GLYPHS: Readonly<Partial<Record<WorkflowHolds, ReactNode>>> = { video: VIDEO_GLYPH, sound: SOUND_GLYPH, text: TEXT_GLYPH };

/** What a file input offers to choose from. */
const ACCEPTS: Readonly<Partial<Record<WorkflowHolds, string>>> = { video: 'video/*', sound: 'audio/*' };

/** A file input that a wire feeds: its name, and where from on hover. */
function WiredFile({ name, from }: { name: string; from: string }) {
    return <Hint hint={`From ${from}`}><span className="core-face__row core-picture-card__wired-file" tabIndex={0}><span className="core-face__name">{name}</span>{LINK_GLYPH}</span></Hint>;
}

// ---- the card ---------------------------------------------------------------------------

export const CorePictureCard = memo(function CorePictureCard({ node, kind, generator, manifest, sockets, promptSocket, fileSockets, socket }: {
    node: GraphNode; kind: Kind; generator: Generator; manifest: PluginManifest;
    /** The output sockets (the picture, `said`), drawn on the picture's own row at the frame's right edge. */
    sockets?: ReactNode;
    /** The words' input socket, drawn at the field's left edge, at the field's height. */
    promptSocket?: ReactNode;
    /** The sockets of the inputs that take a file, each drawn at its row's left edge. */
    fileSockets?: ReadonlyMap<string, ReactNode>;
    /** What makes a reference slot the socket of its input, for wires (`NodeWrapper`). */
    socket?: SocketProps;
}) {
    const root = useRef<HTMLDivElement>(null);
    const onScreen = useOnScreen(root);
    const maker = usePictureMaker({ node, kind, generator, visible: onScreen });
    const { picture, ratio, busy, showSaid, prompt, promptFrom, draft, field } = maker;
    const { made, holds } = generator;
    const [madeRatio, setMadeRatio] = useState(holds === 'video' ? 16 / 9 : FLAT);
    const isPicture = holds === 'picture';
    const frameRatio = Math.max(0.5, Math.min(2, isPicture || maker.preview ? ratio : madeRatio));
    const empty = <div className="core-picture-card__empty"><EmptyCue glyph={isPicture ? EMPTY_GLYPH : MADE_GLYPHS[holds] ?? FILE_GLYPH} words={kind.comfyui ? HINTS.workflowEmpty : HINTS.pictureEmpty}>{null}</EmptyCue></div>;
    // Studio shows the generators at the top of the patch: one inside a group opens nowhere.
    const studio = splitStoreId(node.id).holder === null && isPicture && !kind.comfyui;
    // Inside a workflow's card is ComfyUI itself, by the same key as inside a group.
    const isWorkflow = Boolean(kind.comfyui);
    useEffect(() => (isWorkflow ? setNodeKeys(node.id, {
        inside: () => {
            useUiViewStore.getState().openComfy(node.id);
            return true;
        },
    }) : undefined), [isWorkflow, node.id]);

    return <div
        ref={root}
        className={`core-picture-card${maker.over ? ' is-drop-target' : ''}`}
        data-picture-card={node.id}
        data-picture-state={maker.status}
        onMouseDown={(event) => event.stopPropagation()}
        onDragOver={maker.dragOver}
        onDragLeave={maker.dragLeave}
        onDrop={maker.drop}
        onPaste={maker.paste}
    >
        <div className="core-picture-card__row">
        <div className="core-picture-card__frame" style={{ aspectRatio: `${frameRatio}`, '--picture-ratio': frameRatio } as CSSProperties} data-busy={busy || undefined} data-behind={maker.behind && picture ? true : undefined}>
            {picture
                ? <Hint hint={showSaid}><span className="core-picture-card__picture" tabIndex={showSaid ? 0 : undefined}><PictureCanvas picture={picture} label={showSaid ?? (prompt || 'Picture')} /></span></Hint>
                : isPicture ? empty : <CoreMade node={node.id} port={made.name} holds={holds} label={`${node.id}: ${made.name}`} empty={empty} onRatio={setMadeRatio} />}
            {busy && <div className="core-picture-card__wash" aria-hidden="true" />}
            {generatorKinds([kind], kind.id).length > 0 && <GeneratorMark kind={kind} kinds={maker.generators} onChoose={maker.swap} />}
            <PictureStatus maker={maker} label={node.id} missing={kind.comfyui?.missing} />
            {studio && <IconButton
                className="core-picture-card__studio"
                label="Open in Studio"
                hint={HINTS.pictureStudio}
                data-picture-studio={node.id}
                onClick={() => useUiViewStore.getState().openStudio(node.id)}
            >
                {STUDIO_GLYPH}
            </IconButton>}
            {kind.comfyui && <IconButton
                className={`core-picture-card__studio${kind.comfyui.missing?.length ? ' is-needed' : ''}`}
                label="Open in ComfyUI"
                hint={HINTS.workflowInside}
                data-picture-inside={node.id}
                onClick={() => useUiViewStore.getState().openComfy(node.id)}
            >
                <IconInside size={14} />
            </IconButton>}
        </div>
        {sockets && <div className="core-picture-card__sockets" data-picture-sockets>{sockets}</div>}
        </div>
        {generator.job && <TakesStrip nodeId={node.id} generator={generator} kind={kind} takes={maker.takes} here={maker.here} judged={maker.judged} costly={maker.costly} more={maker.more} onBack={maker.back} busy={busy} />}
        {maker.takesRefs && <>
            <ReferenceSlots
                nodeId={node.id}
                generator={generator}
                driven={maker.driven}
                outside={maker.outside}
                socket={socket}
                pending={maker.pending}
                over={maker.over}
                onChoose={maker.choosePhoto}
                onRemove={maker.remove}
                onRowMouseUp={(port, event) => {
                    const props = socket?.(port);
                    props?.onMouseUp?.(event);
                }}
            />
            <PhotoPicker maker={maker} id={node.id} />
        </>}
        {generator.files.map((port) => <div key={port.name} className="core-picture-card__field">
            <div className="core-picture-card__in-socket">{fileSockets?.get(port.name)}</div>
            {maker.driven[port.name]
                ? <WiredFile name={portWords(port.name)} from={maker.driven[port.name]!} />
                : <BlobRow node={node} kind={kind.id} port={port} value={typeof maker.data[port.name] === 'string' ? maker.data[port.name] as string : ''} name={portWords(port.name)} accept={ACCEPTS[kind.comfyui?.sockets?.in?.[port.name] ?? 'file']} />}
        </div>)}
        <div className="core-picture-card__ask">
            {/* One field, the input's own socket at its left edge: wired, it reads what the wire brings, quietly, and Enter in it still makes. */}
            {generator.prompt && <div className="core-picture-card__field" data-picture-wired={promptFrom || undefined}>
                {promptSocket && <div className="core-picture-card__in-socket" data-picture-in-socket>{promptSocket}</div>}
                <Hint {...HINTS.picturePrompt}>
                    <textarea
                        ref={field}
                        className={`core-picture-card__prompt oj-input${promptFrom ? ' is-wired' : ''}`}
                        rows={1}
                        aria-label={`${node.id} prompt`}
                        aria-description={promptFrom ? HINTS.pictureWired.hint.replace('{from}', promptFrom) : undefined}
                        placeholder={promptFrom ? '' : kind.comfyui ? portWords(generator.prompt.name) : 'Describe a picture'}
                        value={promptFrom ? maker.wiredWords : draft}
                        readOnly={Boolean(promptFrom)}
                        onChange={(event) => {
                            if (!promptFrom) maker.setDraft(event.target.value);
                        }}
                        onKeyDown={maker.onKey}
                    />
                </Hint>
                {promptFrom && <Hint hint={HINTS.pictureWired.hint.replace('{from}', promptFrom)} explain={HINTS.pictureWired.explain}>
                    <span className="core-picture-card__link" role="img" aria-label={HINTS.pictureWired.hint.replace('{from}', promptFrom)} tabIndex={0} data-picture-link={promptFrom}>{LINK_GLYPH}</span>
                </Hint>}
            </div>}
            <MakeButton maker={maker} kind={kind} onMake={() => void maker.make()} onStop={maker.stop} />
        </div>
        <PictureTools node={node} manifest={manifest} kind={kind} generator={generator} maker={maker} />
    </div>;
});

/** The hidden file input the plus opens: photos chosen become references. */
export function PhotoPicker({ maker, id }: { maker: Pick<PictureMaker, 'picker' | 'addFiles'>; id: string }) {
    const { picker, addFiles } = maker;
    return <input
        ref={picker}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        hidden
        data-picture-picker={id}
        onChange={(event) => {
            addFiles(photoFiles(event.target.files));
            event.target.value = '';
        }}
    />;
}

/** The row under the words: the three shapes, and More. */
function PictureTools({ node, manifest, kind, generator, maker }: {
    node: GraphNode; manifest: PluginManifest; kind: Kind; generator: Generator; maker: PictureMaker;
}) {
    const [open, setOpen] = useState(false);
    const more = hasMore(kind, generator, maker.driven, maker.data);
    if (!maker.canShape && !more) return null;
    return <>
        <div className="core-picture-card__tools" onKeyDown={(event) => {
            // Space and Enter press the focused icon; they reach no canvas shortcut.
            if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
        }}>
            {maker.canShape && <ShapeIcons shape={maker.shape} onShape={maker.chooseShape} />}
            {more && <MoreToggle open={open} onToggle={() => setOpen((was) => !was)} />}
        </div>
        {open && <MoreSettings node={node} manifest={manifest} kind={kind} generator={generator} driven={maker.driven} />}
    </>;
}
