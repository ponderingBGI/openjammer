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
import { splitStoreId } from '../../core/coreGroups';
import { SLOT_DRAG_TYPE, TAKE_DRAG_TYPE, takeThumb } from '../../core/corePhotos';
import { PHOTO_KIND, PHOTO_SAID, referenceSlots, takeGone, takeIsCurrent, type ReferenceSlot, type Take } from '../../core/pictureRefs';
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

/** Whether a node is a job (its picture changes only with its inputs). */
function useSourceIsJob(node: string | undefined): boolean {
    return useCoreRuntime((state) => {
        const session = state.binding?.session;
        const kind = node ? session?.patch.nodes.get(node)?.kind : undefined;
        return kind ? session?.kinds.get(kind)?.clock === 'job' : false;
    });
}

/** A filled slot: what is wired in, small, with a remove control on hover or focus. */
function FilledSlot({ nodeId, slot, socket, onRemove }: { nodeId: string; slot: ReferenceSlot; socket: Record<string, unknown>; onRemove: () => void }) {
    const { holder } = splitStoreId(nodeId);
    const [source] = splitRef(slot.from!);
    const sourceId = holder ? `${holder}/${source}` : source;
    const job = useSourceIsJob(source);
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(`${sourceId}.${splitRef(slot.from!)[1]}`, { side: SLOT_SIDE, node: sourceId, job, poll: job ? 0 : 1000, visible });
    const isPhoto = useCoreRuntime((s) => s.binding?.session.patch.nodes.get(source)?.kind === PHOTO_KIND);
    const said = useCoreValue(isPhoto ? `${sourceId}.${PHOTO_SAID}` : null);
    const hint = (isPhoto && said && unquoteText(said).trim()) || slot.from!;
    return <div
        ref={box}
        className="core-picture-slot core-picture-slot--filled"
        role="group"
        aria-label={`${slot.port}: ${slot.from}`}
        data-picture-slot={slot.port}
        data-slot-state="filled"
        draggable
        onDragStart={(event) => {
            event.dataTransfer.setData(SLOT_DRAG_TYPE, JSON.stringify({ from: slot.from, node: nodeId }));
            event.dataTransfer.effectAllowed = 'link';
        }}
        {...socket}
    >
        <Hint hint={hint} explain={HINTS.pictureRef.explain} keys={HINTS.pictureRef.keys}>
            <span
                className="core-picture-slot__face"
                tabIndex={0}
                role="img"
                aria-label={`Reference ${slot.port}${hint !== slot.from ? `: ${hint}` : ''}`}
                onKeyDown={(event) => {
                    if (event.key === 'Delete' || event.key === 'Backspace') {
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
                {state.picture ? <PictureCanvas picture={state.picture} label={slot.from!} className="core-picture-slot__thumb" /> : null}
            </span>
        </Hint>
        <Hint {...HINTS.pictureRefRemove}>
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
        </Hint>
    </div>;
}

/**
 * The row of reference slots. `socket` makes a slot an input's socket;
 * `onChoose` opens the file picker for the free slot; `onRemove` takes a
 * slot away; `onDropRef` takes a slot or a take dragged here from elsewhere.
 */
export const ReferenceSlots = memo(function ReferenceSlots({ nodeId, generator, driven, socket, pending, over, onChoose, onRemove, onRowMouseUp }: {
    nodeId: string;
    generator: Pick<Generator, 'images'>;
    driven: Readonly<Record<string, string>>;
    socket?: SocketProps;
    pending: SlotPending;
    /** A photo is dragged over the card: the free slot is where it goes. */
    over: boolean;
    onChoose: () => void;
    onRemove: (port: string) => void;
    /** A wire let go over the row, not on a slot: it lands on the free slot. */
    onRowMouseUp?: (port: string, event: ReactMouseEvent) => void;
}) {
    const { filled, free } = referenceSlots(generator, driven);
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

/** One take's thumbnail. */
const TakeThumb = memo(function TakeThumb({ hash }: { hash: string }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const [picture, setPicture] = useState<CorePicture | null>(null);
    useEffect(() => {
        if (!session) return undefined;
        let live = true;
        void takeThumb(session, hash, 96).then((found) => {
            if (live) setPicture(found);
        });
        return () => {
            live = false;
        };
    }, [session, hash]);
    return picture ? <PictureCanvas picture={picture} label="" className="core-picture-take__thumb" /> : <span className="core-picture-take__thumb core-picture-take__thumb--empty" />;
});

/** The strip: shown from the second take on. `onBack` goes back to a take. */
export function TakesStrip({ nodeId, generator, kind, takes, here, more, onBack, busy }: {
    nodeId: string;
    generator: Pick<Generator, 'prompt'>;
    kind: Kind;
    takes: Take[];
    here: Map<string, string>;
    more: () => void;
    onBack: (take: Take) => void;
    busy: boolean;
}) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const { local } = splitStoreId(nodeId);
    // The patch changes with every op: the ring follows what the node holds now.
    const [version, setVersion] = useState(0);
    useEffect(() => {
        if (!session) return undefined;
        return session.on('op', () => setVersion((v) => v + 1));
    }, [session]);
    const hereSet = useMemo(() => new Set(here.keys()), [here]);
    const current = useMemo(() => {
        if (!session) return -1;
        const model = { kinds: session.kinds, patch: session.patch, layout: session.layout };
        return takes.findIndex((take) => takeIsCurrent(take, model, local, kind));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the patch's
    }, [session, takes, local, kind, version]);
    const [focused, setFocused] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    if (takes.length < 2) return null;
    const stop = Math.min(focused, takes.length - 1);
    const tabStop = current >= 0 && focused === 0 ? current : stop;
    const focusAt = (at: number) => {
        const next = Math.max(0, Math.min(takes.length - 1, at));
        setFocused(next);
        list.current?.querySelectorAll<HTMLElement>('[data-take]')[next]?.focus();
    };
    const choose = (take: Take, at: number) => {
        if (busy || at === current || takeGone(take, hereSet)) return;
        onBack(take);
    };
    const onKey = (event: KeyboardEvent<HTMLDivElement>, at: number) => {
        const take = takes[at]!;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') focusAt(at + 1);
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') focusAt(at - 1);
        else if (event.key === 'Home') focusAt(0);
        else if (event.key === 'End') focusAt(takes.length - 1);
        else if (event.key === 'Enter' || event.key === ' ') choose(take, at);
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
    return <div
        ref={list}
        className="core-picture-takes"
        role="listbox"
        aria-label="Takes"
        aria-orientation="horizontal"
        data-picture-takes
        onScroll={(event) => {
            const el = event.currentTarget;
            if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 48) more();
        }}
    >
        {takes.map((take, at) => {
            const gone = takeGone(take, hereSet);
            const shown = at === current;
            const hint = gone ? HINTS.pictureTakeGone : shown ? HINTS.pictureTakeShown : HINTS.pictureTake;
            const words = take.inputs.get(generator.prompt.name);
            return <Hint key={take.key} hint={hint.hint} explain={hint.explain} keys={gone || shown ? undefined : HINTS.pictureTake.keys}>
                <div
                    className="core-picture-take"
                    role="option"
                    aria-selected={shown}
                    aria-disabled={gone ? true : undefined}
                    aria-label={`Take ${takes.length - at}${words ? `: ${words.replace(/^"|"$/g, '')}` : ''}`}
                    tabIndex={at === tabStop ? 0 : -1}
                    data-take={take.picture}
                    data-take-state={gone ? 'gone' : shown ? 'shown' : 'take'}
                    draggable={!gone || undefined}
                    onDragStart={(event: DragEvent<HTMLDivElement>) => {
                        event.dataTransfer.setData(TAKE_DRAG_TYPE, JSON.stringify({ node: nodeId, picture: take.picture }));
                        event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onFocus={() => setFocused(at)}
                    onClick={() => choose(take, at)}
                    onKeyDown={(event) => onKey(event, at)}
                >
                    <TakeThumb hash={take.picture!} />
                </div>
            </Hint>;
        })}
    </div>;
}
