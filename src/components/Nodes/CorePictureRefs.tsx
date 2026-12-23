/**
 * The Picture card's reference slots and takes strip (`CorePictureCard.tsx`).
 *
 * - **Slots**, above the words: one small square for each picture input a
 *   wire fills, showing what comes in, then one empty slot with a plus until
 *   every input is used. Each slot is that input's socket (a wire lands on
 *   it; a wire let go over the row lands on the free one). The plus chooses
 *   a photo (Enter or Space too); a filled slot shows a remove control on
 *   hover or focus (Delete or Backspace). A slot dragged onto another
 *   Picture's row wires it there too. No labels: the hints say it.
 * - **Takes**, under the picture: what the node made before, newest first,
 *   the one shown now ringed. A click (or the arrows and Enter) goes back
 *   to it for free; one dragged out onto the canvas becomes a Photo node,
 *   onto another Picture's slots a reference. A take whose photo is gone is
 *   dimmed and does nothing.
 */

import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { useCorePicture, useOnScreen } from '../../core/useCorePicture';
import type { CorePicture, Generator } from '../../core/corePictures';
import { splitRef, unquoteText, type Kind } from '../../core/protocol';
import { scopeOf, splitStoreId } from '../../core/coreGroups';
import type { CoreSession } from '../../core/CoreSession';
import type { CoreModel } from '../../core/projection';
import { goBackFed, SLOT_DRAG_TYPE, TAKE_DRAG_TYPE, takeThumb } from '../../core/corePhotos';
import { localTake, PHOTO_KIND, PHOTO_SAID, referenceSlots, takeGone, takeIsCurrent, type ReferenceSlot, type Take, type TakeGone } from '../../core/pictureRefs';
import { HINTS } from '../../hints';
import { PictureCanvas } from './CorePicture';

/** The props that make an element the socket of an input (`NodeWrapper`'s handlers): where a wire lands. */
export type SocketProps = (port: string) => Record<string, unknown> & {
    onMouseUp?: (event: ReactMouseEvent) => void;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
};

/** What the free slot shows while a photo comes in: being read, or why it could not be. */
export type SlotPending = { state: 'reading' } | { state: 'failed'; why: string } | null;

const PLUS_GLYPH = <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M8 3.5v9M3.5 8h9" /></svg>;
const REMOVE_GLYPH = <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>;

/** How long after a slot is taken away by keyboard the plus takes the focus: the edit's answer, about. */
const FOCUS_AFTER_REMOVE_MS = 250;

/** The longest side a slot's thumbnail asks for: 32 px at twice the pixels. */
const SLOT_SIDE = 64;

/** The patch at a level (a group's inside for `holder`) as the session holds it, or null when not read yet. */
function levelOf(session: CoreSession | undefined, holder: string | null): CoreModel | null {
    if (!session) return null;
    return scopeOf({ kinds: session.kinds, patch: session.patch, layout: session.layout }, session.insides ?? new Map(), holder)?.model ?? null;
}

/** The kind of a node at a level (`holder`: the group it is inside, or null). */
function useKindAt(holder: string | null, node: string | undefined): string | undefined {
    return useCoreRuntime((state) => (node ? levelOf(state.binding?.session, holder)?.patch.nodes.get(node)?.kind : undefined));
}

/**
 * A filled slot: what is wired in, small, with a remove control on hover or
 * focus. One a port of the group the card is in feeds (`slot.outside`) shows
 * what feeds the port, one level up; its wire is outside, so it has no
 * remove control and does not drag.
 */
function FilledSlot({ nodeId, slot, socket, onRemove }: { nodeId: string; slot: ReferenceSlot; socket: Record<string, unknown>; onRemove: () => void }) {
    const { holder } = splitStoreId(nodeId);
    // What comes in, as a store ref: at the card's level, or (fed from outside) already one.
    const ref = slot.from ? (slot.outside || !holder ? slot.from : `${holder}/${slot.from}`) : null;
    const sourceId = ref ? splitRef(ref)[0] : null;
    const at = sourceId ? splitStoreId(sourceId) : null;
    const sourceKind = useKindAt(at?.holder ?? null, at?.local);
    const job = useCoreRuntime((s) => (sourceKind ? s.binding?.session.kinds.get(sourceKind)?.clock === 'job' : false));
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(ref, { side: SLOT_SIDE, node: sourceId ?? undefined, job, poll: job ? 0 : 1000, visible });
    const isPhoto = sourceKind === PHOTO_KIND;
    const said = useCoreValue(isPhoto ? `${sourceId}.${PHOTO_SAID}` : null);
    const named = slot.from ?? HINTS.pictureRefOutside.hint;
    const hint = (isPhoto && said && unquoteText(said).trim()) || named;
    const own = !slot.outside;
    return <div
        ref={box}
        className="core-picture-slot core-picture-slot--filled"
        role="group"
        aria-label={`${slot.port}: ${named}`}
        data-picture-slot={slot.port}
        data-slot-state="filled"
        data-slot-outside={slot.outside || undefined}
        draggable={own || undefined}
        onDragStart={(event) => {
            if (!own) return;
            event.dataTransfer.setData(SLOT_DRAG_TYPE, JSON.stringify({ from: slot.from, node: nodeId }));
            event.dataTransfer.effectAllowed = 'link';
        }}
        {...socket}
    >
        <Hint hint={hint} explain={own ? HINTS.pictureRef.explain : HINTS.pictureRefOutside.explain} keys={own ? HINTS.pictureRef.keys : undefined}>
            <span
                className="core-picture-slot__face"
                tabIndex={0}
                role="img"
                aria-label={`Reference ${slot.port}${hint !== slot.from ? `: ${hint}` : ''}`}
                onKeyDown={(event) => {
                    if (own && (event.key === 'Delete' || event.key === 'Backspace')) {
                        event.preventDefault();
                        event.stopPropagation();
                        // A focused element taken away says no blur: its hint would stay. The keyboard goes on from the plus.
                        const row = event.currentTarget.closest('[data-picture-slots]');
                        event.currentTarget.blur();
                        onRemove();
                        setTimeout(() => row?.querySelector<HTMLElement>('.core-picture-slot--free')?.focus(), FOCUS_AFTER_REMOVE_MS);
                    }
                }}
            >
                {state.picture ? <PictureCanvas picture={state.picture} label={named} className="core-picture-slot__thumb" /> : null}
            </span>
        </Hint>
        {own && <Hint {...HINTS.pictureRefRemove}>
            <button
                type="button"
                className="core-picture-slot__remove"
                aria-label={`Remove reference ${slot.port}`}
                tabIndex={-1}
                data-slot-remove={slot.port}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    onRemove();
                }}
            >
                {REMOVE_GLYPH}
            </button>
        </Hint>}
    </div>;
}

/**
 * The row of reference slots. `socket` makes a slot an input's socket;
 * `onChoose` opens the file picker for the free slot; `onRemove` takes a
 * slot away; `onDropRef` takes a slot or a take dragged here from elsewhere.
 */
export const ReferenceSlots = memo(function ReferenceSlots({ nodeId, generator, driven, outside, socket, pending, over, onChoose, onRemove, onRowMouseUp }: {
    nodeId: string;
    generator: Pick<Generator, 'images'>;
    driven: Readonly<Record<string, string>>;
    /** The inputs a port of the group the card is in feeds, with what feeds each (`fedFromOutside`). */
    outside?: ReadonlyMap<string, string | null>;
    socket?: SocketProps;
    pending: SlotPending;
    /** A photo is dragged over the card: the free slot is where it goes. */
    over: boolean;
    onChoose: () => void;
    onRemove: (port: string) => void;
    /** A wire let go over the row, not on a slot: it lands on the free slot. */
    onRowMouseUp?: (port: string, event: ReactMouseEvent) => void;
}) {
    const { filled, free } = referenceSlots(generator, driven, outside);
    if (!generator.images.length) return null;
    const freeState = pending?.state ?? (over ? 'over' : 'empty');
    const freeHint = pending?.state === 'failed' ? pending.why : pending?.state === 'reading' ? HINTS.pictureRefReading.hint : HINTS.pictureRefAdd.hint;
    const freeExplain = pending?.state === 'failed' ? HINTS.pictureRefFailed.explain : pending?.state === 'reading' ? HINTS.pictureRefReading.explain : HINTS.pictureRefAdd.explain;
    return <div
        className="core-picture-slots"
        role="group"
        aria-label="References"
        data-picture-slots
        onMouseUp={(event) => {
            const port = free ?? filled[filled.length - 1]?.port;
            if (port && onRowMouseUp) onRowMouseUp(port, event);
        }}
    >
        {/* Where a wire into a reference ends: the card's left edge, on this row. Before the slots, so the
            canvas (which measures a wire from the first element that names its port) ends it here, not on a
            slot inside the card, where it ran under the card and came out of its edge at no slot's height. */}
        {filled.filter((slot) => !slot.outside).map((slot) => {
            const props = socket?.(slot.port);
            return props ? <span key={`end:${slot.port}`} className="core-picture-slots__end" aria-hidden="true" data-picture-slot-end data-node-id={props['data-node-id'] as string} data-port-id={slot.port} /> : null;
        })}
        {filled.map((slot) => <FilledSlot key={slot.port} nodeId={nodeId} slot={slot} socket={socket?.(slot.port) ?? {}} onRemove={() => onRemove(slot.port)} />)}
        {free && <Hint hint={freeHint} explain={freeExplain} keys={pending ? undefined : HINTS.pictureRefAdd.keys}>
            <button
                type="button"
                className="core-picture-slot core-picture-slot--free"
                aria-label={pending?.state === 'failed' ? `Add a reference: ${pending.why}` : pending?.state === 'reading' ? 'Reading the photo' : 'Add a reference'}
                aria-busy={pending?.state === 'reading' || undefined}
                data-picture-slot={free}
                data-slot-state={freeState}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => {
                    if (pending?.state !== 'reading') onChoose();
                }}
                onKeyDown={(event) => {
                    // Enter and Space press it; they reach no canvas shortcut.
                    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                }}
                {...(socket?.(free) ?? {})}
            >
                {PLUS_GLYPH}
                {pending?.state === 'reading' && <span className="core-picture-slot__wash" aria-hidden="true" />}
            </button>
        </Hint>}
    </div>;
});

// ---- takes --------------------------------------------------------------------------------

/** How often, and how far apart, a take's thumbnail that could not be read is asked for again. */
const THUMB_TRIES = 8;
const THUMB_AGAIN_MS = 1500;

/** One take's thumbnail, asked at `side` (twice what it is drawn at). */
const TakeThumb = memo(function TakeThumb({ hash, side }: { hash: string; side: number }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const [picture, setPicture] = useState<CorePicture | null>(null);
    useEffect(() => {
        if (!session) return undefined;
        let live = true;
        let timer: ReturnType<typeof setTimeout> | null = null;
        // A take listed the moment its job is done may not be readable yet: asked again a few times, a second apart.
        const ask = (left: number) => {
            void takeThumb(session, hash, side).then((found) => {
                if (!live) return;
                if (found || left <= 0) setPicture(found);
                else timer = setTimeout(() => ask(left - 1), THUMB_AGAIN_MS);
            });
        };
        ask(THUMB_TRIES);
        return () => {
            live = false;
            if (timer) clearTimeout(timer);
        };
    }, [session, hash, side]);
    return picture ? <PictureCanvas picture={picture} label="" className="core-picture-take__thumb" /> : <span className="core-picture-take__thumb core-picture-take__thumb--empty" />;
});

const DOWNLOAD_GLYPH = <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M8 2.5v7.5M4.8 7l3.2 3.2L11.2 7M3 13.5h10" /></svg>;

/**
 * The strip: on the card, one row under the picture shown from the second
 * take on. As Studio's contact sheet (`layout="sheet"`): larger, shown from
 * the first take, a column (or a row, `orientation`), with `coming` empty
 * frames first for the takes a row of Makes has still to make, and a
 * download control on each take. `onBack` goes back to a take.
 */
export function TakesStrip({ nodeId, generator, kind, takes, here, judged, costly, more, onBack, busy, layout = 'strip', orientation = 'horizontal', coming = 0, onDownload }: {
    nodeId: string;
    generator: Pick<Generator, 'prompt'>;
    kind: Kind;
    takes: Take[];
    here: Map<string, string>;
    /** Whether each take comes back for free, by key (`useTakeJudgement`); a take not judged yet is dimmed only for a photo gone. */
    judged?: ReadonlyMap<string, TakeGone>;
    /** Takes that started a job after all when gone back to: dimmed. */
    costly?: ReadonlySet<string>;
    more: () => void;
    onBack: (take: Take) => void;
    busy: boolean;
    layout?: 'strip' | 'sheet';
    orientation?: 'horizontal' | 'vertical';
    /** Empty frames before the takes: takes still to come. */
    coming?: number;
    /** Save a take as a file (the sheet's control on hover, and D). */
    onDownload?: (take: Take) => void;
}) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const { holder, local } = splitStoreId(nodeId);
    // The patch changes with every op: the ring follows what the node holds now.
    const [version, setVersion] = useState(0);
    useEffect(() => {
        if (!session) return undefined;
        // An edit at the top, or inside a group (a card inside one reads its inside).
        const bump = () => setVersion((v) => v + 1);
        const offs = [session.on('op', bump), session.on('inside', bump)];
        return () => offs.forEach((off) => off());
    }, [session]);
    const hereSet = useMemo(() => new Set(here.keys()), [here]);
    /** Why a take does not come back for free, or null: judged, else a photo gone at least. */
    const goneOf = (take: Take): TakeGone => (costly?.has(take.key) ? 'changed' : judged?.has(take.key) ? judged.get(take.key)! : takeGone(localTake(take, holder), hereSet, kind));
    const current = useMemo(() => {
        // The node's own level: a card inside a group reads the group's inside.
        const model = levelOf(session ?? undefined, holder);
        if (!model || !session) return -1;
        const fed = goBackFed(session, nodeId, kind);
        // What going back cannot set decides too: a take made from another picture than the one wired in now is not shown.
        return takes.findIndex((take) => judged?.get(take.key) !== 'changed' && !costly?.has(take.key) && takeIsCurrent(localTake(take, holder), model, local, kind, fed));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the patch's
    }, [session, takes, holder, local, kind, version, judged, costly, nodeId]);
    const [focused, setFocused] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    const sheet = layout === 'sheet';
    if (takes.length < (sheet ? 1 : 2) && !(sheet && coming > 0)) return null;
    const stop = Math.min(focused, takes.length - 1);
    const tabStop = current >= 0 && focused === 0 ? current : stop;
    const focusAt = (at: number) => {
        const next = Math.max(0, Math.min(takes.length - 1, at));
        setFocused(next);
        list.current?.querySelectorAll<HTMLElement>('[data-take]')[next]?.focus();
    };
    const choose = (take: Take, at: number) => {
        if (busy || at === current || goneOf(take)) return;
        onBack(take);
    };
    const onKey = (event: KeyboardEvent<HTMLDivElement>, at: number) => {
        const take = takes[at]!;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') focusAt(at + 1);
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') focusAt(at - 1);
        else if (event.key === 'Home') focusAt(0);
        else if (event.key === 'End') focusAt(takes.length - 1);
        else if (event.key === 'Enter' || event.key === ' ') choose(take, at);
        else if (onDownload && (event.key === 'd' || event.key === 'D') && !event.ctrlKey && !event.metaKey && !event.altKey) onDownload(take);
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
    return <div
        ref={list}
        className={`core-picture-takes${sheet ? ' core-picture-takes--sheet' : ''}`}
        role="listbox"
        aria-label="Takes"
        aria-orientation={orientation}
        aria-busy={coming > 0 || undefined}
        data-picture-takes
        data-takes-layout={layout}
        onScroll={(event) => {
            const el = event.currentTarget;
            // The end of the list, whichever way it runs: more takes are asked for.
            if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 48 && el.scrollWidth > el.clientWidth) more();
            else if (el.scrollTop + el.clientHeight >= el.scrollHeight - 48 && el.scrollHeight > el.clientHeight) more();
        }}
    >
        {/* Takes a row of Makes has still to make: empty frames, filled one by one as each comes. */}
        {Array.from({ length: coming }, (_, at) => <Hint key={`coming:${at}`} {...HINTS.studioComing}>
            <div className="core-picture-take core-picture-take--coming" aria-hidden="true" data-take-state="coming" data-take-coming={at === coming - 1 ? 'next' : 'later'}>
                <span className="core-picture-take__thumb core-picture-take__thumb--empty" />
                {at === coming - 1 && <span className="core-picture-take__wash" />}
            </div>
        </Hint>)}
        {takes.map((take, at) => {
            const why = goneOf(take);
            const changed = why === 'changed';
            const gone = why !== null;
            const shown = at === current;
            const hint = changed ? HINTS.pictureTakeChanged : gone ? HINTS.pictureTakeGone : shown ? HINTS.pictureTakeShown : HINTS.pictureTake;
            // The sheet says D downloads; the strip's keys are as they were.
            const keys = gone || shown ? undefined : HINTS.pictureTake.keys;
            const words = generator.prompt && take.inputs.get(generator.prompt.name);
            return <Hint key={take.key} hint={hint.hint} explain={onDownload ? `${hint.explain} D downloads it.` : hint.explain} keys={keys}>
                <div
                    className="core-picture-take"
                    role="option"
                    aria-selected={shown}
                    aria-disabled={gone ? true : undefined}
                    aria-label={`Take ${takes.length - at}${words ? `: ${words.replace(/^"|"$/g, '')}` : ''}`}
                    tabIndex={at === tabStop ? 0 : -1}
                    data-take={take.picture ?? take.file}
                    data-take-state={gone ? 'gone' : shown ? 'shown' : 'take'}
                    draggable={(!gone && take.picture !== null) || undefined}
                    onDragStart={(event: DragEvent<HTMLDivElement>) => {
                        event.dataTransfer.setData(TAKE_DRAG_TYPE, JSON.stringify({ node: nodeId, picture: take.picture }));
                        event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onFocus={() => setFocused(at)}
                    onClick={() => choose(take, at)}
                    onKeyDown={(event) => onKey(event, at)}
                >
                    {take.picture ? <TakeThumb hash={take.picture} side={sheet ? 240 : 96} /> : <span className="core-picture-take__thumb core-picture-take__thumb--file">{takes.length - at}</span>}
                    {onDownload && <button
                        type="button"
                        className="core-picture-take__download"
                        aria-label={`Download take ${takes.length - at}`}
                        tabIndex={-1}
                        data-take-download={take.picture}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            onDownload(take);
                        }}
                    >
                        {DOWNLOAD_GLYPH}
                    </button>}
                </div>
            </Hint>;
        })}
    </div>;
}
