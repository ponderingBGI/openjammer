/**
 * Asking, over the whole canvas: the pebble at rest, the field where the
 * person points, and every ask that is at work. Mounted once.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccount } from '../../ai/ask/account';
import { loadAskWork } from '../../ai/ask/loadWork';
import { useQuestions } from '../../ai/assistant/allow';
import { readyEar } from '../../ai/voice/ear';
import { followTalkbacks, type Take } from '../../ai/voice/talkback';
import { talkInTurns } from '../../ai/voice/turns';
import { useCoreRuntime } from '../../core/coreRuntime';
import { drawUnknownDevices } from '../../ai/unknownDevices';
import type { Position } from '../../engine/types';
import { useBindingSet } from '../../keymap/useKeymap';
import { chosenInSong } from '../../song/chosen';
import { buildMenuCtx, buildPaletteCtx } from '../../store/actionContext';
import { useAskStore } from '../../store/askStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import type { ActionCtx } from '../../store/commandRegistry';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { keyComboToString, matchesKeyCombo, useKeybindingsStore } from '../../store/keybindingsStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { AskField, type FieldPlace } from './AskField';
import { AskLines, type AskLine } from './AskLines';
import { AskAgent } from './AskAgent';
import { AskPebble } from './AskPebble';
import { AskTrace } from './AskTrace';
import { commandNamed, pickCommand } from './commands';
import { useCommandSources } from './useCommandSources';
import { canvasBox, cardsOnScreen, middleOf, nodeOnScreen, onCanvas, onDock, pebbleBox, wholeCanvas } from './onScreen';
import type { OpenAsk } from './openAsk';
import { useFollowsDock } from '../Dock/dockMotion';
import { pointerNow } from '../../utils/pointer';
import { useAgentWork } from './useAgentWork';
import { useHold } from './useHold';
import type { Box } from './useMorph';
import './Ask.css';

interface Open extends FieldPlace {
    /** Counts the openings, so that each one is a field of its own. */
    id: number;
    start: 'words' | 'who';
    words: string;
    offer: 'now' | 'soon' | false;
    /** Where on the canvas it is about. */
    at?: Position;
    /** The node it is about. */
    pointing?: string;
    byPebble: boolean;
    /** What is added gets a track of its own. */
    ownTrack?: boolean;
}

/** Room kept to the canvas's edge, and between the field and the node it is about. */
const EDGE = 16;
const BESIDE = 12;
/** The room the field may still grow into below. */
const GROWS = 250;
/** The room it needs under or over a node: as tall as it is with the sign-in in it. */
const ROOM = 200;
/** The string of an agent from outside, among those of the asks. */
const AGENT = -1;
/** One slip under another. */
const SLIP = 46;

/** Where an ask was made: on the canvas, or at the pebble, and the box it was made in. */
interface Made {
    spot: Position;
    from: Box;
    atPebble?: boolean;
}

/** Whether there is no room over the pebble: with the song all the way up it is in the top bar. */
const hangsUnder = (pebble: Box): boolean => pebble.y + pebble.height < GROWS;

const nodeUnder = (x: number, y: number): string | undefined => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;

/** Within the canvas, with room to grow down. */
function within(x: number, y: number, width: number, grows = GROWS): { x: number; y: number } {
    const canvas = canvasBox();
    return {
        x: Math.max(canvas.x + EDGE, Math.min(canvas.x + canvas.width - width - EDGE, x)),
        y: Math.max(canvas.y + EDGE, Math.min(canvas.y + canvas.height - grows, y)),
    };
}

/** Under the node, over it or beside it, never on it: where it lies on no other card, and best where it may still grow. */
function besideNode(id: string, node: DOMRect, width: number, height: number): { x: number; y: number } {
    const canvas = canvasBox();
    const cards = cardsOnScreen(id);
    const { x } = within(node.left, 0, width);
    const { y } = within(0, node.top, width);
    const sides = [
        { x, y: node.bottom + BESIDE, room: canvas.y + canvas.height - node.bottom - BESIDE },
        // Under its other end, where the card to the right of it reaches further down.
        { x: within(node.right - width, 0, width).x, y: node.bottom + BESIDE, room: canvas.y + canvas.height - node.bottom - BESIDE },
        { x, y: node.top - BESIDE - height, room: node.top - BESIDE - canvas.y },
        { x: node.right + BESIDE, y, room: node.right + BESIDE + width <= canvas.x + canvas.width ? ROOM : 0 },
        { x: node.left - BESIDE - width, y, room: node.left - BESIDE - width >= canvas.x ? ROOM : 0 },
    ].filter(({ room }) => room + BESIDE >= height);
    const free = sides.filter((side) => !cards.some((card) => side.x < card.right && card.left < side.x + width && side.y < card.bottom && card.top < side.y + height));
    return free.find(({ room }) => room >= ROOM) ?? free[0] ?? sides[0] ?? { x, y: Math.max(canvas.y + EDGE, node.top - BESIDE - height) };
}

export function AskHost() {
    useCommandSources();
    const asks = useAskStore((state) => state.asks);
    const agent = useAgentWork();
    /** A program of the person's asks whether it may: that hangs at the pebble too. */
    const asked = useQuestions(({ questions }) => questions.length > 0);
    const canvas = wholeCanvas(useCanvasStore((state) => state.canvasRect));
    const corner = useFollowsDock<HTMLDivElement>();
    const held = useAskStore((state) => state.held);
    const [open, setOpen] = useState<Open | null>(null);
    const openings = useRef(0);
    /** Where each ask was made: on the canvas, and the box it was made in. */
    const [made, setMade] = useState<ReadonlyMap<number, Made>>(new Map());
    /** The same of the ask that waits for an account: it goes off from there. */
    const [waiting, setWaiting] = useState<Made | null>(null);
    const strands = useRef(new Map<number, HTMLElement>());
    const [pulledOver, setPulledOver] = useState<{ node: string; x: number; y: number } | null>(null);
    const combo = useKeybindingsStore((state) => state.getBinding('commandBar.toggle'));
    const { held: keyHeld, press } = useHold();
    const [pebbleHeld, setPebbleHeld] = useState(false);
    // ComfyUI's page has its own things in the corners, and the words of the song have the screen to themselves.
    const aside = useUiViewStore((state) => state.surface === 'comfyui' || state.surface === 'words' || state.surface === 'songs');

    useEffect(drawUnknownDevices, []);

    // What is said into a talkback of the patch, with nothing on the screen touched.
    const { binding, hub } = useCoreRuntime();
    const account = useAccount((state) => state.account);
    useEffect(() => {
        if (!binding || !hub) return undefined;
        const { ready, hear, call } = useAskStore.getState();
        const about = () => ({ inside: useCanvasNavigationStore.getState().currentViewNodeId, chosen: [...useGraphStore.getState().selectedNodeIds], inSong: chosenInSong(), asked: performance.now() });
        const atPebble = (id: number) => {
            const from = pebbleBox(canvasBox());
            setMade((all) => new Map([...all].slice(-20)).set(id, { spot: { x: 0, y: 0 }, from, atPebble: true }));
        };
        const onTake = (take: Take) => {
            const id = hear({
                ...take,
                about: about(),
                command: (words) => {
                    const ctx = buildPaletteCtx();
                    const action = commandNamed(words, ctx);
                    if (action) pickCommand(action, ctx, words);
                    return action?.title;
                },
            });
            atPebble(id);
            return id;
        };
        return followTalkbacks(binding, binding.session, hub, onTake, (line) => call(line, about, atPebble, (one) => talkInTurns(one, onTake)), () => void ready(true).then(readyEar).catch(() => {}));
        // Whoever does the asking now is made ready too.
    }, [binding, hub, account]);

    /** Open the field about a place on the screen; with no place, in the middle. */
    const openAt = useCallback((point: { x: number; y: number } | null, more: Partial<Pick<Open, 'start' | 'words' | 'offer' | 'ownTrack'>> & { from?: Box } = {}) => {
        // Here by the time they have said it.
        void loadAskWork().catch(() => {});
        void useAskStore.getState().ready().then(readyEar).catch(() => {});
        const canvas = canvasBox();
        const inside = point && onCanvas(point) ? point : null;
        const node = inside ? nodeUnder(inside.x, inside.y) : undefined;
        const at = inside ?? { x: canvas.x + canvas.width / 2 - 170, y: canvas.y + canvas.height * 0.36 };
        // As tall as it was at its tallest: its words stay where they are as the list gets shorter.
        let tallest = GROWS;
        const place: FieldPlace['place'] = ({ width, height }) => {
            tallest = Math.max(tallest, height + EDGE);
            const box = node ? nodeOnScreen(node) : null;
            // Its string comes to lie under the pointer.
            return box ? besideNode(node!, box, width, height) : within(at.x - 28, at.y - 24, width, tallest);
        };
        setOpen({
            id: ++openings.current,
            start: more.start ?? 'words',
            words: more.words ?? '',
            // About a node there is something to say, and nothing to add.
            offer: !node && (more.offer ?? 'soon'),
            from: more.from ?? { x: at.x - 6, y: at.y - 6, width: 12, height: 12 },
            place,
            at: inside ? useCanvasStore.getState().screenToCanvas(inside) : undefined,
            pointing: node,
            byPebble: more.from !== undefined,
            ownTrack: more.ownTrack,
        });
    }, []);

    /** Open it about what is chosen on the dock: just above the dock, over the place pointed at. Where the dock leaves no room there, right under what was pointed at. */
    const openOver = useCallback(
        (point: { x: number; y: number }, words?: string, ownTrack = false) => {
            openAt(null, { words, ownTrack });
            const from = { x: point.x - 6, y: point.y - 6, width: 12, height: 12 };
            const place: FieldPlace['place'] = ({ width, height }) => {
                const canvas = canvasBox();
                const { x } = within(point.x - 28, 0, width);
                const above = canvas.y + canvas.height - BESIDE - height;
                return { x, y: above >= canvas.y + EDGE ? above : Math.min(window.innerHeight - GROWS, point.y + BESIDE * 4) };
            };
            setOpen((now) => now && { ...now, from, place, offer: ownTrack && 'now' });
        },
        [openAt],
    );

    const openFromPebble = useCallback(
        (from: Box) => {
            openAt(null, { from });
            setOpen((now) => now && { ...now, place: ({ height }) => ({ x: from.x, y: hangsUnder(from) ? from.y + from.height + BESIDE : from.y + from.height - height }) });
        },
        [openAt],
    );

    const close = useCallback(() => {
        setOpen(null);
        useAskStore.getState().drop();
    }, []);

    useBindingSet(
        useMemo(
            () => ({
                id: 'ask',
                scope: 'global' as const,
                entries: [
                    {
                        actionId: 'commandBar.toggle',
                        run: (event) => {
                            const pointer = pointerNow();
                            if (pointer && onDock(pointer)) openOver(pointer);
                            else openAt(pointer);
                            if (event.code) press(event.code);
                            return true;
                        },
                    },
                ],
            }),
            [openAt, openOver, press],
        ),
    );

    // With the field open, its key is still its key: held again, it listens again. Where it asks who pays, it starts anew.
    const isOpen = open !== null;
    useEffect(() => {
        if (!isOpen || !combo) return;
        const again = (event: KeyboardEvent) => {
            if (!matchesKeyCombo(event, combo)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            const field = document.querySelector<HTMLElement>('.ask-field textarea');
            if (field) field.focus({ preventScroll: true });
            else {
                useAskStore.getState().drop();
                openAt(pointerNow());
            }
            press(event.code);
        };
        window.addEventListener('keydown', again, true);
        return () => window.removeEventListener('keydown', again, true);
    }, [isOpen, combo, press, openAt]);

    // Other places in the app that open it (`openAsk`).
    useEffect(() => {
        const ask = (event: Event) => {
            const { at, over, track, words, who } = (event as CustomEvent<OpenAsk>).detail;
            if (over) return openOver(over, words, track);
            openAt(at ? useCanvasStore.getState().canvasToScreen(at) : null, { words, start: who ? 'who' : 'words', offer: at || track ? 'now' : 'soon', ownTrack: track });
        };
        window.addEventListener('openjammer:ask', ask);
        return () => window.removeEventListener('openjammer:ask', ask);
    }, [openAt, openOver]);

    // An ask whose account did not pay comes back for another one, where it was asked.
    useEffect(() => {
        if (!held || isOpen) return;
        const { canvasToScreen } = useCanvasStore.getState();
        openAt(held.at ? canvasToScreen(held.at) : null, { start: 'who' });
    }, [held, isOpen, openAt]);

    /** What an ask is about, besides its words. */
    const about = () => ({ at: open?.at, inside: useCanvasNavigationStore.getState().currentViewNodeId, pointing: open?.pointing, chosen: [...useGraphStore.getState().selectedNodeIds], inSong: open?.pointing ? undefined : chosenInSong(), asked: performance.now() });
    /** Its slip stays where it was asked; one asked at the pebble hangs above it. */
    const placeOf = (from: Box): Made => ({ spot: useCanvasStore.getState().screenToCanvas({ x: from.x, y: from.y }), from, atPebble: open?.byPebble && !hangsUnder(open.from) });

    const onAsk = async (words: string, from: Box) => {
        if (!open) return 'going' as const;
        const id = await useAskStore.getState().ask({ words, ...about() });
        const place = placeOf(from);
        if (id === null) {
            setWaiting(place);
            return 'held' as const;
        }
        setMade((all) => new Map([...all].slice(-20)).set(id, place));
        return 'going' as const;
    };

    const onSaid = (sound: Float32Array<ArrayBuffer>, from: Box, words?: Promise<string | null>) => {
        const ctx = context();
        const id = useAskStore.getState().hear({
            sound,
            words,
            about: about(),
            command: (words) => {
                const action = commandNamed(words, ctx);
                if (action) pickCommand(action, ctx, words);
                return action?.title;
            },
        });
        const place = placeOf(from);
        setMade((all) => new Map([...all].slice(-20)).set(id, place));
        // Should it have to wait for an account.
        setWaiting(place);
        close();
    };

    const strandOf = useCallback((id: number, element: HTMLElement | null) => {
        if (element) strands.current.set(id, element);
        else strands.current.delete(id);
    }, []);

    const agentStrand = useCallback((element: HTMLElement | null) => strandOf(AGENT, element), [strandOf]);

    /** What a command is run on: where the person points, or the canvas as a whole. */
    const context = (): ActionCtx => {
        if (open?.ownTrack) return { ...buildPaletteCtx(), ownTrack: true };
        const node = open?.pointing ? useGraphStore.getState().nodes.get(open.pointing) : undefined;
        if (node || !open?.at) return node ? { ...buildMenuCtx({ point: open!.at!, node }), point: undefined } : buildPaletteCtx();
        return buildMenuCtx({ point: open.at });
    };

    const lines: AskLine[] = asks.flatMap((ask) => (ask.phase === 'failed' ? [] : ask.touched.map((node) => ({ node, from: () => middleOf(strands, ask.id), mood: 'working' as const }))));
    if (agent) lines.push(...agent.touched.map((node) => ({ node, from: () => middleOf(strands, AGENT), mood: 'working' as const })));
    if (open?.pointing) lines.push({ node: open.pointing, from: () => null, mood: 'about' });
    if (pulledOver) lines.push({ node: pulledOver.node, from: () => pulledOver, mood: 'about' });

    const placed = new Map<string, number>();
    /** The slips of the asks: those made on the canvas, or those made at the pebble, which go where it goes. */
    const traces = (here: boolean) => asks.map((ask) => {
        const { spot, from, atPebble = false } = made.get(ask.id) ?? waiting ?? {
            spot: ask.at ?? useCanvasStore.getState().screenToCanvas({ x: canvas.x + EDGE, y: canvas.y + EDGE }),
            from: { x: canvas.x + EDGE, y: canvas.y + EDGE, width: 40, height: 40 },
        };
        if (atPebble !== here) return null;
        // Asked at one place, one after another: they hang one under the other.
        const near = atPebble ? 'pebble' : `${Math.round(spot.x / 80)}:${Math.round(spot.y / 80)}`;
        const before = placed.get(near) ?? (atPebble && (agent || asked) ? 1 : 0);
        placed.set(near, before + 1);
        const pebble = atPebble ? pebbleBox(canvas) : undefined;
        return <AskTrace key={ask.id} ask={ask} spot={spot} pebble={pebble} below={before * SLIP} from={pebble ?? from} strand={strandOf} />;
    });

    return (
        <>
            <div className="ask">
                <AskLines lines={lines} />
                {traces(false)}
                {open && <AskField key={open.id} from={open.from} place={open.place} start={open.start} words={open.words} offer={open.offer} context={context} talking={keyHeld || pebbleHeld} onSaid={onSaid} onAsk={onAsk} onClose={close} />}
            </div>
            <div ref={corner} className="ask-corner" hidden={aside}>
                <div className="ask-corner__hangs">
                    {traces(true)}
                    <AskAgent pebble={pebbleBox(canvas)} work={agent} strand={agentStrand} />
                </div>
                <AskPebble
                    open={open?.byPebble ?? false}
                    keys={combo && keyComboToString(combo)}
                    onPress={openFromPebble}
                    onHold={(box) => {
                        if (box) openFromPebble(box);
                        setPebbleHeld(box !== null);
                    }}
                    onDrop={(at) => openAt(at)}
                    onPull={(at) => {
                        const node = at && nodeUnder(at.x, at.y);
                        setPulledOver(node ? { node, ...at } : null);
                    }}
                />
            </div>
        </>
    );
}
