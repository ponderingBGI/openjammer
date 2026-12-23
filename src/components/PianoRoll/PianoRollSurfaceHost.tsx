import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { arrangementLengthTicks, timebase } from '../../song/time';
import { HandMarks } from '../Arrangement/HandMarks';
import { RulerStack } from '../Arrangement/RulerStack';
import { rulerHeight } from '../Arrangement/rulerHeight';
import { TimelineNotices } from '../Arrangement/TimelineNotices';
import { useFollowsDock } from '../Dock/dockMotion';
import { PianoRollSurface, SURFACE_GUTTER } from './PianoRoll';
import { surfaceOpeningPxPerTick } from './geometry';
import { applyPianoRollQuantize, auditionPianoRollNote } from './actions';

/*
 * The ruler's corner is exactly the roll's key-bed gutter, so bar 1's tick sits
 * on tick 0 of the notes. With the arrangement's 200px corner it sat 124px to
 * the right — a ruled surface whose ruler measured the wrong place.
 */
const HEADER_WIDTH = SURFACE_GUTTER;
/** The strip with the clip's own start and end, between the ruler and the notes. */
const CLIP_STRIP = 18;

export function PianoRollSurfaceHost({ active, visible = active }: { active: boolean; visible?: boolean }) {
    const arrangement = useArrangementStore((state) => state.arrangement);
    const clipId = useUiViewStore((state) => state.pianoRollClipId);
    const viewport = useEditingContextStore((state) => state.viewports.pianoroll);
    const gridUnit = useEditingContextStore((state) => state.gridUnit);
    const snapMode = useEditingContextStore((state) => state.snapMode);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const follow = useFollowsDock<HTMLDivElement>();
    const attach = useCallback((element: HTMLDivElement | null) => { rootRef.current = element; follow(element); }, [follow]);
    const [hostSize, setHostSize] = useState({ width: 1000, height: 700 });
    const track = arrangement?.tracks.find((item) => item.clips.some((clip) => clip.id === clipId));
    const clip = track?.clips.find((item) => item.id === clipId);
    const source = clip && arrangement?.sources?.[clip.sourceId];
    const width = hostSize.width;
    const wheelTicksPerBar = arrangement ? timebase(arrangement).ticksPerBar : 3840;
    const canRender = Boolean(arrangement && track && clip && source?.kind === 'midi' && clipId);

    useEffect(() => {
        if (!active) return;
        rootRef.current?.focus({ preventScroll: true });
        useEditingContextStore.setState({ enteredTrackId: track?.id ?? track?.ref ?? null, enteredClipId: clipId });
        return () => useEditingContextStore.setState({ enteredClipId: null });
    }, [active, clipId, track?.id, track?.ref]);
    /*
     * OPEN FITTED (F4). One write, on the transition into a clip — not on every
     * render, or the player's own zoom would be reset under their hands on the
     * next resize.
     */
    const openedClipId = useRef<string | null>(null);
    useEffect(() => {
        if (!active || !clip || !arrangement) { if (!active) openedClipId.current = null; return; }
        if (openedClipId.current === clipId) return;
        openedClipId.current = clipId ?? null;
        const context = useEditingContextStore.getState();
        context.setViewport('pianoroll', {
            pxPerTick: surfaceOpeningPxPerTick(Math.max(1, hostSize.width - HEADER_WIDTH), clip.lengthTick, arrangement.ppq ?? 960, context.viewports.arrangement.pxPerTick),
            leftTick: Math.max(0, clip.startTick),
        });
    }, [active, arrangement, clip, clipId, hostSize.width]);
    useEffect(() => {
        const element = rootRef.current;
        if (!element || typeof ResizeObserver === 'undefined') return;
        const measure = () => setHostSize({ width: element.clientWidth || 1000, height: element.clientHeight || 700 });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!canRender) return;
        const element = rootRef.current;
        if (!element) return;
        const onWheel = (event: WheelEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
            event.preventDefault();
            useEditingContextStore.getState().zoomAt('pianoroll', Math.max(0, event.clientX - HEADER_WIDTH), Math.exp(-event.deltaY * .002), wheelTicksPerBar);
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
    }, [canRender, wheelTicksPerBar]);
    if (!arrangement || !track || !clip || source?.kind !== 'midi' || !clipId) return null;
    const tb = timebase(arrangement);
    const fieldWidth = Math.max(1, width - HEADER_WIDTH);
    const contentWidth = Math.max(fieldWidth, arrangementLengthTicks(arrangement) * viewport.pxPerTick + fieldWidth * .25);
    const sections = (arrangement.locations ?? []).filter((location) => location.kind !== 'loop' && location.kind !== 'punch');
    const loop = (arrangement.locations ?? []).find((location) => location.kind === 'loop');
    const zoomBy = (pointer: number, factor: number, pan: number) => {
        const context = useEditingContextStore.getState();
        context.zoomAt('pianoroll', Math.max(0, pointer - pan), factor, tb.ticksPerBar);
        const next = useEditingContextStore.getState().viewports.pianoroll;
        if (pan) context.setViewport('pianoroll', { leftTick: Math.max(0, next.leftTick - pan / next.pxPerTick) });
    };
    const close = () => useUiViewStore.getState().closePianoRoll();

    return <div ref={attach} className="arrangement-surface piano-roll-surface-host song-interior" style={{ '--arrangement-header-width': `${HEADER_WIDTH}px`, '--arrangement-ruler-height': `${rulerHeight(sections)}px` } as CSSProperties} data-surface-root="pianoroll" tabIndex={-1} role="region" aria-label={`Piano roll — ${track.name ?? track.ref}`} hidden={!visible} inert={!active ? true : undefined} aria-hidden={!active} onKeyDownCapture={(event) => { if (event.key !== 'Escape') return; const target = event.target as HTMLElement; if (target.matches('input, select, textarea, [contenteditable="true"]')) { event.preventDefault(); event.stopPropagation(); target.blur(); } }}>
        <TimelineNotices />
        <RulerStack surface="pianoroll" fieldWidth={fieldWidth} contentWidth={contentWidth} scrollLeft={viewport.leftTick * viewport.pxPerTick} pxPerTick={viewport.pxPerTick} ticksPerBar={tb.ticksPerBar} beatsPerBar={tb.beatsPerBar} gridUnit={gridUnit} snapOn={snapMode === 'magnetic'} sections={sections} songEnd={arrangementLengthTicks(arrangement)} loop={loop} onZoom={zoomBy} corner={<HandMarks hands={false} />} />
        <div className="piano-roll__clip-brackets" aria-label={`Clip bounds ${clip.startTick} to ${clip.startTick + clip.lengthTick}`}><i style={{ left: HEADER_WIDTH + (clip.startTick - viewport.leftTick) * viewport.pxPerTick }}>[</i><i style={{ left: HEADER_WIDTH + (clip.startTick + clip.lengthTick - viewport.leftTick) * viewport.pxPerTick }}>]</i></div>
        <PianoRollSurface trackId={track.id ?? track.ref} clipId={clipId} pxPerTick={viewport.pxPerTick} leftTick={viewport.leftTick} height={Math.max(320, hostSize.height - rulerHeight(sections) - CLIP_STRIP)} onClose={close} onQuantize={applyPianoRollQuantize} onAudition={(pitch, velocity, phase) => auditionPianoRollNote(track.ref, pitch, velocity, phase)} />
    </div>;
}
