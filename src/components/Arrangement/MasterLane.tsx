import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { Hint, IconMaster } from '@openjammer/oj-ui';
import { planEdit } from '../../ai/ask/patchText';
import { useCoreRuntime } from '../../core/coreRuntime';
import { besideTrack, bringBeside, useMaster } from '../../core/compare';
import { songId } from '../../core/coreSongNotes';
import { besideLines, MASTER } from '../../core/master';
import { patchAfter } from '../../core/joins';
import { playsAtOnce } from '../../core/playsAtOnce';
import type { NodeData } from '../../engine/types';
import { HINTS } from '../../hints';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { placesOnCanvas } from '../../utils/canvasInSight';
import { useGestureBracket } from '../Nodes/nodeControls';
import { useDialled } from '../Nodes/useDialled';
import { sayDb } from './laneLevel';
import { ownPointerGesture } from './pointerGestureLifetime';
import { CompareButton } from './CompareButton';
import { emptyLoudness, heldDown, listenToSong, loudWith, SILENT, wholeLoudness, type Loudness, type Setting } from './songLoudness';
import { registerScrollWriter, usePlayheadTransform, type ScrollPlace } from './usePlayheadTransform';
import { carriesSound, soundsIn } from './useSoundDrop';
import { heldSounds } from '../../utils/droppedFiles';

/** The line goes this far up and down, in dB, as the master's gain does. */
const MOST = 24;
/** The loudest that is drawn, in LUFS, at the top of the lane, and the softest, at its bottom. */
const [TOP, BOTTOM] = [-4, -40];
/** So many decibels held down by the ceiling fill the lane from the top. */
const HELD = 24;
/** A hand this near to 0 dB is on it. */
const HOLDS_PX = 3;
const FINE = 0.1;

/** In the ruler's corner: the song gets a master, or goes without again. */
export function MasterButton() {
    const master = useMaster();
    const binding = useCoreRuntime((state) => state.binding);
    if (!binding?.session.kinds.has(MASTER)) return null;
    const press = () => {
        if (master !== undefined) {
            const { selectNode, deleteSelected } = useGraphStore.getState();
            selectNode(master);
            return deleteSelected();
        }
        void binding.applyEdit((model, claimed) => {
            const joined = playsAtOnce(model, claimed, MASTER);
            // A song that stands beside this one from before is led to it again.
            const beside = besideTrack(useArrangementStore.getState().arrangement);
            const lines = joined && [...joined, ...(beside ? besideLines(patchAfter(model.patch, joined), songId(beside.id ?? beside.ref)) : [])];
            const plan = lines && planEdit(model, claimed, lines.join('\n'), placesOnCanvas());
            return plan && !('refused' in plan) ? plan.lines : null;
        }, 'Add master');
    };
    return <Hint {...HINTS.master}><button type="button" className="arrangement-corner__button" aria-label="Master" aria-pressed={master !== undefined} onClick={press}><IconMaster size={15} /></button></Hint>;
}

/**
 * The whole song, under its tracks: how loud it is all along, drawn as it is
 * played, and how loud that makes it as a whole. The line across turns all of
 * it up or down; what the master's ceiling then holds down hangs from the top.
 */
export const MasterLane = memo(function MasterLane({ master, pxPerTick, place, width, headerWidth, ppq }: {
    master: string;
    pxPerTick: number;
    /** Where the lanes are scrolled to, now. */
    place: ScrollPlace;
    width: number;
    headerWidth: number;
    ppq: number;
}) {
    const data = useGraphStore((state) => state.nodes.get(master)?.data) as Record<string, unknown> | undefined;
    const chosen = useGraphStore((state) => state.selectedNodeIds.size === 1 && state.selectedNodeIds.has(master));
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const { value: gain, driven, turn } = useDialled(master, 'gain', undefined, Number(data?.['gain'] ?? 0));
    const { value: ceiling } = useDialled(master, 'ceiling', undefined, Number(data?.['ceiling'] ?? -1));
    const { begin, end } = useGestureBracket();
    const [pulling, setPulling] = useState(false);
    /** A song is held over it, to be compared with, or is on its way in. */
    const [taking, setTaking] = useState(false);
    const laneRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const headRef = useRef<HTMLDivElement>(null);
    const heard = useMemo<Loudness>(() => emptyLoudness(ppq), [ppq]);
    const [whole, setWhole] = useState<number | undefined>(undefined);

    const now = useRef({ gain, ceiling, pxPerTick, scrollLeft: 0, width });
    const paint = useCallback(() => paintLoudness(canvasRef.current, heard, now.current), [heard]);
    useEffect(() => {
        now.current = { gain, ceiling, pxPerTick, scrollLeft: place.left, width };
        paint();
        setWhole(wholeLoudness(heard, now.current));
    }, [gain, ceiling, pxPerTick, place, width, paint, heard]);
    useEffect(() => registerScrollWriter(({ left }) => {
        if (left === now.current.scrollLeft) return;
        now.current.scrollLeft = left;
        paint();
    }), [paint]);
    useEffect(() => {
        if (!isPlaying) return undefined;
        const off = listenToSong(master, heard, () => ({ gain: now.current.gain, ceiling: now.current.ceiling }), paint);
        // Read, not watched: four times a second is as often as a number can be read.
        const timer = setInterval(() => setWhole(wholeLoudness(heard, now.current)), 250);
        return () => {
            clearInterval(timer);
            off();
            setWhole(wholeLoudness(heard, now.current));
        };
    }, [isPlaying, master, heard, paint]);
    const scrolled = useCallback(() => place.left, [place]);
    usePlayheadTransform(headRef, pxPerTick, isPlaying, undefined, scrolled);

    const set = (to: number) => {
        const db = Math.round(Math.max(-MOST, Math.min(MOST, to)) * 10) / 10;
        if (driven || db === now.current.gain) return;
        if (turn) return turn(db);
        begin();
        useGraphStore.getState().updateNodeData<NodeData>(master, { gain: db });
    };
    const press = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || driven) return;
        event.preventDefault();
        const height = laneRef.current!.getBoundingClientRect().height || 1;
        const from = gain;
        let at = gain;
        let y = event.clientY;
        setPulling(true);
        const finish = (kept: boolean) => {
            release();
            if (!kept) set(from);
            end();
            setPulling(false);
        };
        const release = ownPointerGesture(event.pointerId, {
            move(native) {
                at -= ((native.clientY - y) / height) * 2 * MOST * (native.shiftKey ? FINE : 1);
                y = native.clientY;
                set(!native.shiftKey && Math.abs(at) < (HOLDS_PX / height) * 2 * MOST ? 0 : at);
            },
            commit: () => finish(true),
            abort: () => finish(false),
        });
    };
    const key = (event: KeyboardEvent) => {
        const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
        if (!way) return;
        event.preventDefault();
        event.stopPropagation();
        set(gain + way * (event.shiftKey ? 3 : 0.5));
        end();
    };
    /** Chosen by its head, as a track is: the next effect goes on the whole song. */
    const choose = () => {
        useEditingContextStore.getState().clearSelection('arrangement');
        useGraphStore.getState().selectNode(master);
    };

    const hands = {
        onDragOver(event: DragEvent) {
            if (event.defaultPrevented || !carriesSound(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setTaking(true);
        },
        onDragLeave(event: DragEvent) {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTaking(false);
        },
        onDrop(event: DragEvent) {
            if (event.defaultPrevented || !carriesSound(event)) return setTaking(false);
            const [sound] = soundsIn(event);
            // One of the library is read from its folder first.
            const [shelf] = heldSounds(event.dataTransfer);
            if (!sound && !shelf) return setTaking(false);
            event.preventDefault();
            void (sound ? Promise.resolve(sound) : shelf!.file().then((file) => ({ file }))).then(bringBeside).finally(() => setTaking(false));
        },
    };

    return (
        <div className={`arrangement-master${chosen ? ' is-chosen' : ''}${pulling ? ' is-levelling' : ''}${taking ? ' is-taking' : ''}`} role="group" aria-label="Master" {...hands}>
            <button type="button" className="arrangement-master__head" style={{ width: headerWidth }} aria-pressed={chosen} onClick={choose}>
                <span>Master</span>
                {whole !== undefined && <Hint {...HINTS.masterLoudness} describe={false}><output>{`${sayDb(whole).slice(0, -3)} LUFS`}</output></Hint>}
            </button>
            <span className="arrangement-master__compare" style={{ left: headerWidth }}><CompareButton /></span>
            <div ref={laneRef} className="arrangement-master__lane" style={{ width }}>
                <canvas ref={canvasRef} aria-hidden="true" />
                <div ref={headRef} className={`arrangement-playhead${isPlaying ? ' is-rolling' : ''}`} aria-hidden="true" />
                <Hint {...HINTS.masterGain} describe={false}>
                    <span
                        className="arrangement-clip__level" role="slider" tabIndex={0} aria-label="Master gain" aria-orientation="vertical"
                        aria-valuemin={-MOST} aria-valuemax={MOST} aria-valuenow={gain} aria-valuetext={sayDb(gain)} aria-disabled={driven || undefined}
                        style={{ top: `${50 - (gain / MOST) * 50}%` } as CSSProperties}
                        onPointerDown={press} onKeyDown={key} onDoubleClick={() => { set(0); end(); }}
                        onPointerMove={(event) => { if (!pulling) event.currentTarget.style.setProperty('--hand', `${event.clientX - event.currentTarget.getBoundingClientRect().left}px`); }}
                    ><b>{sayDb(gain)}</b></span>
                </Hint>
            </div>
        </div>
    );
});

interface View extends Setting {
    pxPerTick: number;
    scrollLeft: number;
    width: number;
}

function paintLoudness(canvas: HTMLCanvasElement | null, { ticks, at }: Loudness, view: View): void {
    const context = canvas?.getContext('2d');
    const { pxPerTick, scrollLeft, width } = view;
    if (!canvas || !context || width <= 0) return;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    const [across, up] = [Math.ceil(width * ratio), Math.ceil(height * ratio)];
    if (canvas.width !== across || canvas.height !== up) [canvas.width, canvas.height] = [across, up];
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const style = getComputedStyle(canvas);
    const step = ticks * pxPerTick;
    const first = Math.max(0, Math.floor(scrollLeft / step));
    const last = Math.min(at.length - 1, Math.ceil((scrollLeft + width) / step));
    /** One shape for all of them, from the edge at `base`: next to each other they would show their seams. */
    const shape = (base: number, tall: (heard: NonNullable<Loudness['at'][number]>) => number, colour: string) => {
        context.beginPath();
        for (let place = first; place <= last; place++) {
            const heard = at[place];
            const reach = heard ? Math.max(0, Math.min(1, tall(heard))) * height : 0;
            const x = place * step - scrollLeft;
            if (reach > 0.5) context.rect(x, base ? base - reach : 0, step + 0.5, reach);
        }
        context.fillStyle = style.getPropertyValue(colour);
        context.fill('nonzero');
    };
    shape(height, (heard) => (loudWith(heard, view) <= SILENT ? 0 : (loudWith(heard, view) - BOTTOM) / (TOP - BOTTOM)), '--loud');
    shape(0, (heard) => heldDown(heard, view) / HELD, '--held');
}
