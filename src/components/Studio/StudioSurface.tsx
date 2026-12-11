/**
 * Studio: the patch shown as one generator and its pictures, with no nodes,
 * wires or sockets. A third surface beside Canvas and Arrangement, for
 * someone who wants a picture and has never seen a node.
 *
 * - **Centre:** the picture shown now, as large as the window allows, in its
 *   own shape. While a job runs, the card's wash and its one pill; empty, a
 *   quiet frame.
 * - **Bottom, one row:** the reference slots, the words, how many, Make (Stop
 *   while running), the shapes, the generator mark and More. Enter makes.
 * - **Right (or under the picture on a narrow window):** every take, newest
 *   first, as a contact sheet: the shown one ringed, a click or the arrows and
 *   Enter go back to one, D or the control on hover saves one as a PNG.
 * - **Top left:** with several generators, one small picture each to switch;
 *   the plus starts another, which is added by its first Make.
 *
 * Everything here is an edit of the same patch through the same code as the
 * Picture card (`usePictureMaker`, `CorePictureParts`, `CorePictureRefs`), so
 * what is made here is on the canvas too. A loaded chunk of its own (`App`).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { dismissHint, Hint, IconButton, StatusPill } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { manifestForDynamic, type PluginManifest } from '../../engine/manifest';
import { getDynamicPlugin } from '../../engine/dynamicRegistry';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { CORE_KIND_KEY, CORE_PLUGIN_PREFIX } from '../../core/nodeKeys';
import { genericDefinition } from '../../core/projection';
import { generatorOf, type Generator } from '../../core/corePictures';
import { useCorePicture } from '../../core/useCorePicture';
import { jobsOf } from '../../core/coreJobs';
import { takeFile } from '../../core/corePhotos';
import type { Take } from '../../core/pictureRefs';
import { generatorPlace, kindAllowed, newGeneratorKind, newGeneratorLines, shownNode, takeFileName } from '../../core/studio';
import { nextCount, TakeSeries, type SeriesState } from '../../core/pictureSeries';
import type { Kind } from '../../core/protocol';
import { HINTS } from '../../hints';
import { useBindingSet } from '../../keymap/useKeymap';
import { HISTORY_ENTRIES } from '../../keymap/history';
import type { BindingSet } from '../../keymap/types';
import { PictureCanvas } from '../Nodes/CorePicture';
import { ReferenceSlots, TakesStrip } from '../Nodes/CorePictureRefs';
import { FailurePill, GeneratorMark, MakeButton, MoreSettings, MoreToggle, PictureStatus, ShapeIcons } from '../Nodes/CorePictureParts';
import { EMPTY_GLYPH, hasMore, LINK_GLYPH, PLUS_GLYPH } from '../Nodes/corePictureGlyphs';
import { PhotoPicker } from '../Nodes/CorePictureCard';
import { usePictureMaker, type Failure } from '../Nodes/usePictureMaker';
import { EmptyCue } from '../Nodes/EmptyCue';
import '../Nodes/CorePictureCard.css';
import './StudioSurface.css';

/** The longest side Studio asks a picture at: the most the engine gives. */
const STUDIO_SIDE = 1024;
/** The side a generator's small picture is asked at (top left). */
const CHIP_SIDE = 96;
/** Below this width, the takes run as a row under the picture. */
const NARROW_QUERY = '(max-width: 899px)';
/** How long a frame waits for its take to be listed once the row is over. */
const COMING_AT_MOST_MS = 8000;
/** Studio's choice of "a new generator, made by its first Make". */
const NEW_GENERATOR = '';

/** Whether the window is narrow: the takes then run under the picture. */
function useNarrow(): boolean {
    const subscribe = useCallback((changed: () => void) => {
        if (typeof window === 'undefined' || !window.matchMedia) return () => {};
        const query = window.matchMedia(NARROW_QUERY);
        query.addEventListener?.('change', changed);
        return () => query.removeEventListener?.('change', changed);
    }, []);
    return useSyncExternalStore(subscribe, () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(NARROW_QUERY).matches : false));
}

/** The generator nodes at the top of the patch, as the canvas holds them, in its order. */
function useGeneratorNodes(): GraphNode[] {
    const nodes = useGraphStore((state) => state.nodes);
    const kinds = useCoreRuntime((state) => state.binding?.session.kinds);
    return useMemo(() => [...nodes.values()].filter((node) => {
        if (node.id.includes('/')) return false;
        const kind = (node.data as Record<string, unknown>)[CORE_KIND_KEY];
        return typeof kind === 'string' && generatorOf(kinds?.get(kind)) !== null;
    }), [nodes, kinds]);
}

/** A node's manifest, for what is under More. */
function manifestOf(node: GraphNode | null, kind: Kind): PluginManifest | null {
    if (!node) return null;
    const id = node.pluginId ?? `${CORE_PLUGIN_PREFIX}${kind.id}`;
    // The canvas registers each core kind as it loads; before it has, the kind's own ports.
    return manifestForDynamic(id, getDynamicPlugin(id) ?? genericDefinition(kind));
}

/** Save bytes as a file, the browser's way. */
function saveFile(bytes: Uint8Array, name: string): void {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- the generators, top left ---------------------------------------------------------------

/** One generator's small picture, to switch to it. */
function GeneratorChip({ node, current, onChoose }: { node: GraphNode; current: boolean; onChoose: () => void }) {
    const { state } = useCorePicture(`${node.id}.picture`, { side: CHIP_SIDE, node: node.id, job: true, poll: 0 });
    return <Hint {...HINTS.studioGenerator}>
        <button
            type="button"
            className="studio__chip"
            aria-label={`Generator ${node.id}`}
            aria-pressed={current}
            data-studio-generator={node.id}
            onClick={onChoose}
        >
            {state.picture ? <PictureCanvas picture={state.picture} label="" className="studio__chip-picture" /> : <span className="studio__chip-empty" aria-hidden="true" />}
        </button>
    </Hint>;
}

/** The row of generators: shown with two or more, or while a new one waits for its first Make; the plus starts another. */
function GeneratorRow({ nodes, shown, onChoose }: { nodes: GraphNode[]; shown: string | null; onChoose: (id: string) => void }) {
    const fresh = shown === null && nodes.length > 0;
    if (nodes.length === 0) return null;
    return <div className="studio__generators" role="group" aria-label="Generators" data-studio-generators>
        {nodes.length + (fresh ? 1 : 0) > 1 && nodes.map((node) => <GeneratorChip key={node.id} node={node} current={node.id === shown} onChoose={() => onChoose(node.id)} />)}
        {fresh && <span className="studio__chip studio__chip--new" aria-hidden="true" data-studio-generator-new />}
        <IconButton className="studio__add" label={HINTS.studioAdd.hint} hint={HINTS.studioAdd} data-studio-add onClick={() => onChoose(NEW_GENERATOR)}>
            {PLUS_GLYPH}
        </IconButton>
    </div>;
}

// ---- how many --------------------------------------------------------------------------------

/** How many takes Make makes: 1, 2 or 4. A click goes on, the arrows step. */
function CountStepper({ count, onCount, disabled }: { count: number; onCount: (count: number) => void; disabled: boolean }) {
    return <Hint {...HINTS.studioCount}>
        <button
            type="button"
            className="studio__count"
            aria-label={`${HINTS.studioCount.hint}: ${count}`}
            aria-disabled={disabled || undefined}
            data-studio-count={count}
            onClick={() => {
                if (!disabled) onCount(count === 4 ? 1 : nextCount(count));
            }}
            onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                if (disabled) return;
                if (event.key === 'ArrowUp' || event.key === 'ArrowRight') onCount(nextCount(count, 1));
                else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') onCount(nextCount(count, -1));
                else return;
                event.preventDefault();
                event.stopPropagation();
            }}
        >
            <span aria-hidden="true">×{count}</span>
        </button>
    </Hint>;
}

// ---- the screen --------------------------------------------------------------------------------

interface MakerProps {
    node: GraphNode | null;
    kind: Kind;
    generator: Generator;
    /** Whether the kind a new generator would be is allowed; with no node and false, Allow shows. */
    allowed: boolean;
    nodes: GraphNode[];
    active: boolean;
}

/** One generator, alone: its picture, its takes and its row. */
function StudioMaker({ node, kind, generator, allowed, nodes, active }: MakerProps) {
    const binding = useCoreRuntime((state) => state.binding);
    const session = binding?.session ?? null;
    const narrow = useNarrow();
    const choose = useUiViewStore((state) => state.chooseStudioNode);
    const settle = useUiViewStore((state) => state.settleStudioNode);
    const chooseKind = useUiViewStore((state) => state.chooseStudioKind);

    // With no node: the first Make adds it, with the words and shape set in the same edit.
    const create = useCallback(async (sets: Record<string, string>): Promise<string | null> => {
        if (!binding) return null;
        let made: string | null = null;
        const result = await binding.applyEdit((model, claimed) => {
            const at = (id: string) => useGraphStore.getState().nodes.get(id)?.position;
            const added = newGeneratorLines(model, kind.id, sets, claimed, generatorPlace(model, at));
            made = added.id;
            return added.lines;
        }, 'Add a generator', { together: true });
        if (!result.ok || !made) return null;
        // The same screen goes on with it: its field, and the row of takes this Make began.
        settle(made);
        return made;
    }, [binding, kind.id, settle]);

    const maker = usePictureMaker({ node, kind, generator, visible: active, side: STUDIO_SIDE, create });
    const { picture, ratio, showSaid, prompt, promptFrom, draft, field } = maker;
    const nodeId = maker.nodeId;

    // ---- how many, and the row of takes
    const [count, setCount] = useState(1);
    const [series, setSeries] = useState<SeriesState | null>(null);
    const [startKeys, setStartKeys] = useState<ReadonlySet<string>>(() => new Set());
    // The row asks for each next take with what the node holds then.
    const another = useRef(maker.another);
    useLayoutEffect(() => {
        another.current = maker.another;
    });
    // The row of takes: made on the first press, and ended when the screen goes (another generator chosen, Studio closed).
    const row = useRef<TakeSeries | null>(null);
    useEffect(() => () => {
        const made = row.current;
        made?.stop();
        made?.close();
    }, []);
    const rowOf = (): TakeSeries | null => {
        if (!row.current && session) {
            const board = jobsOf(session);
            row.current = new TakeSeries({
                onEnd: (listener) => board.onEnd(listener),
                onBegin: (listener) => board.onBegin(listener),
                another: () => another.current(),
                cancel: (at) => board.cancel(at),
                changed: (state) => setSeries(state),
            });
        }
        return row.current;
    };
    const running = Boolean(series?.running);
    // A row needs the engine's job news and an input that makes another take.
    const canRow = maker.live === true && Boolean(generator.again);
    // Empty frames for the takes of the row not listed yet: all it will make while it runs, then those it made
    // (the history lists a take a moment after its job is done), so a frame fills and never blinks out first.
    const arrived = maker.takes.filter((take) => !startKeys.has(take.key)).length;
    const expected = !series ? 0 : running ? series.total : series.ended === 'none' ? 0 : series.done;
    const coming = Math.max(0, expected - arrived);
    // A take that is never listed (a kept picture answered the words) leaves no frame waiting for ever.
    useEffect(() => {
        if (running || coming === 0) return undefined;
        const timer = setTimeout(() => setSeries(null), COMING_AT_MOST_MS);
        return () => clearTimeout(timer);
    }, [running, coming]);
    const busy = maker.busy || running;

    /**
     * The press: Enter or Make. A row of 1, 2 or 4 pressed takes. While one
     * runs, only changed words (or shape) press again: the engine lets the
     * newest press replace the running job (the latest confirm wins), and
     * the row starts over for them; the same words ask nothing.
     */
    const press = () => {
        if (busy && !(maker.canReplace && maker.nodeId)) return;
        if (!maker.hasWords) {
            field.current?.focus();
            return;
        }
        const takes = canRow ? rowOf() : null;
        if (!takes) {
            void maker.make();
            return;
        }
        setStartKeys(new Set(maker.takes.map((take) => take.key)));
        // A job running now is replaced by this press: the engine says its end before the new one begins.
        void takes.begin(count, () => maker.make(), { replacing: maker.job !== null });
    };
    const stop = () => {
        if (running) row.current?.stop();
        else maker.stop();
    };
    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            event.preventDefault();
            press();
            return;
        }
        maker.onKey(event);
        // Typing: the hint has said what it had to.
        dismissHint();
    };

    // The field has the keyboard when Studio opens, and when another generator is shown.
    useEffect(() => {
        if (!active) return undefined;
        const frame = requestAnimationFrame(() => {
            field.current?.focus({ preventScroll: true });
            // Focus given, not walked to: the field's hint would cover the picture the moment Studio opens.
            dismissHint();
        });
        return () => cancelAnimationFrame(frame);
    }, [active, nodeId, field]);

    const download = (take: Take) => {
        if (!session || !take.picture) return;
        const at = maker.takes.indexOf(take);
        void takeFile(session, take.picture).then((bytes) => {
            if (bytes) saveFile(bytes, takeFileName(take, maker.takes.length - at));
        });
    };

    const [moreOpen, setMoreOpen] = useState(false);
    const manifest = manifestOf(node, kind);
    const more = node !== null && manifest !== null && hasMore(kind, generator, maker.driven, maker.data);

    // No node and the kind not allowed: the card's Allow, before anything is asked.
    const notAllowed: Failure | null = !node && !allowed
        ? { kind: 'grant', reason: `${kind.id} runs a program on this computer. If you trust it, allow it with: oj grant ${kind.id}`, about: kind.id }
        : null;
    const label = nodeId ?? kind.id;
    const frameRatio = Math.max(0.4, Math.min(2.5, ratio));
    const shownMaker = { ...maker, busy, canStop: maker.canStop || running };

    return <div
        className={`studio__stage${maker.over ? ' is-drop-target' : ''}${narrow ? ' is-narrow' : ''}`}
        data-studio-state={maker.status}
        data-studio-node={nodeId ?? ''}
        onDragOver={maker.dragOver}
        onDragLeave={maker.dragLeave}
        onDrop={maker.drop}
        onPaste={maker.paste}
    >
        <GeneratorRow nodes={nodes} shown={nodeId} onChoose={choose} />
        <div className="studio__main">
            <div className="studio__view">
                <div className="studio__frame" style={{ '--studio-ratio': frameRatio } as CSSProperties} data-busy={busy || undefined} data-behind={maker.behind && picture && !running ? true : undefined} data-studio-frame>
                    {picture
                        ? <Hint hint={showSaid}><span className="studio__picture" tabIndex={showSaid ? 0 : undefined}><PictureCanvas picture={picture} label={showSaid ?? (prompt || 'Picture')} /></span></Hint>
                        : <div className="studio__empty"><EmptyCue glyph={EMPTY_GLYPH} words={HINTS.studioEmpty}>{null}</EmptyCue></div>}
                    {busy && <div className="core-picture-card__wash" aria-hidden="true" />}
                    {notAllowed && !busy
                        ? <div className="core-picture-card__status" role="status" aria-live="polite"><FailurePill failure={notAllowed} nodeId={label} /></div>
                        : <PictureStatus maker={shownMaker} label={label} />}
                </div>
            </div>
            {generator.job && <aside className="studio__sheet" aria-label="Contact sheet">
                <TakesStrip
                    nodeId={nodeId ?? ''}
                    generator={generator}
                    kind={kind}
                    takes={maker.takes}
                    here={maker.here}
                    judged={maker.judged}
                    costly={maker.costly}
                    more={maker.more}
                    onBack={maker.back}
                    busy={busy}
                    layout="sheet"
                    orientation={narrow ? 'horizontal' : 'vertical'}
                    coming={coming}
                    onDownload={download}
                />
            </aside>}
        </div>
        <div className="studio__bar-box">
            {moreOpen && more && node && manifest && <div className="studio__more" role="group" aria-label="More settings">
                <MoreSettings node={node} manifest={manifest} kind={kind} generator={generator} driven={maker.driven} />
            </div>}
            <div className="studio__bar" data-studio-bar onKeyDown={(event) => {
                // Space and Enter press the focused control; they reach no shortcut of another surface.
                if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
            }}>
                {maker.takesRefs && <>
                    <ReferenceSlots
                        nodeId={nodeId ?? kind.id}
                        generator={generator}
                        driven={maker.driven}
                        outside={maker.outside}
                        pending={maker.pending}
                        over={maker.over}
                        onChoose={maker.choosePhoto}
                        onRemove={maker.remove}
                    />
                    <PhotoPicker maker={maker} id={nodeId ?? kind.id} />
                </>}
                <div className="core-picture-card__field studio__field" data-picture-wired={promptFrom || undefined}>
                    <Hint {...HINTS.picturePrompt}>
                        <textarea
                            ref={field}
                            className={`core-picture-card__prompt studio__prompt oj-input${promptFrom ? ' is-wired' : ''}`}
                            rows={1}
                            aria-label="Describe a picture"
                            aria-description={promptFrom ? HINTS.pictureWired.hint.replace('{from}', promptFrom) : undefined}
                            placeholder={promptFrom ? '' : 'Describe a picture'}
                            value={promptFrom ? maker.wiredWords : draft}
                            readOnly={Boolean(promptFrom)}
                            onChange={(event) => {
                                if (!promptFrom) maker.setDraft(event.target.value);
                            }}
                            onKeyDown={onKey}
                            data-studio-prompt
                        />
                    </Hint>
                    {promptFrom && <Hint hint={HINTS.pictureWired.hint.replace('{from}', promptFrom)} explain={HINTS.pictureWired.explain}>
                        <span className="core-picture-card__link" role="img" aria-label={HINTS.pictureWired.hint.replace('{from}', promptFrom)} tabIndex={0} data-picture-link={promptFrom}>{LINK_GLYPH}</span>
                    </Hint>}
                </div>
                {canRow && <CountStepper count={count} onCount={setCount} disabled={running} />}
                <MakeButton maker={{ ...shownMaker, makeReady: maker.makeReady && !running }} onMake={press} onStop={stop} stopping={running} />
                {maker.canShape && <ShapeIcons shape={maker.shape} onShape={maker.chooseShape} />}
                {maker.generators.length > 0 && <GeneratorMark className="studio__mark" kind={kind} kinds={maker.generators} onChoose={(to) => {
                    // A node changes its kind in place; with none yet, the kind its first Make adds.
                    if (node) maker.swap(to);
                    else chooseKind(to);
                }} />}
                {more && <MoreToggle open={moreOpen} onToggle={() => setMoreOpen((was) => !was)} />}
            </div>
        </div>
    </div>;
}

/** What Studio shows in place of a generator: an empty frame and one pill. */
function QuietState({ words, state }: { words: { hint: string; explain: string }; state: string }) {
    return <div className="studio__stage" data-studio-state={state}>
        <div className="studio__main">
            <div className="studio__view">
                <div className="studio__frame" style={{ '--studio-ratio': 1 } as CSSProperties} data-studio-frame>
                    <div className="studio__empty"><EmptyCue glyph={EMPTY_GLYPH} words={HINTS.pictureEmpty}>{null}</EmptyCue></div>
                    <div className="core-picture-card__status" role="status">
                        <StatusPill status="idle" hint={words} className="core-picture-card__pill" tabIndex={0} data-studio-quiet={state}>{words.hint}</StatusPill>
                    </div>
                </div>
            </div>
        </div>
    </div>;
}

/** What Studio shows now: a generator, or why there is none. */
function StudioContent({ active }: { active: boolean }) {
    const binding = useCoreRuntime((state) => state.binding);
    const kinds = useCoreRuntime((state) => state.binding?.session.kinds);
    const nodes = useGeneratorNodes();
    const chosen = useUiViewStore((state) => state.studioNodeId);
    const pick = useUiViewStore((state) => state.studioPick);
    const picked = useUiViewStore((state) => state.studioKind);
    if (inWebCore()) return <QuietState words={HINTS.studioWeb} state="web" />;
    if (!binding || !kinds) return <QuietState words={HINTS.studioWaiting} state="waiting" />;
    const shown = chosen === NEW_GENERATOR ? null : shownNode(nodes.map((node) => node.id), chosen);
    const node = shown ? nodes.find((each) => each.id === shown) ?? null : null;
    if (node) {
        const kind = kinds.get((node.data as Record<string, unknown>)[CORE_KIND_KEY] as string);
        const generator = generatorOf(kind);
        if (kind && generator) return <StudioMaker key={pick} node={node} kind={kind} generator={generator} allowed={kindAllowed(kind)} nodes={nodes} active={active} />;
    }
    // No generator yet: the one its first Make adds.
    const offered = newGeneratorKind(kinds.values());
    if (!offered) return <QuietState words={HINTS.studioNone} state="none" />;
    const pickedKind = picked ? kinds.get(picked) : undefined;
    const kind = pickedKind && generatorOf(pickedKind) ? pickedKind : offered.kind;
    const allowed = kind === offered.kind ? offered.allowed : kindAllowed(kind);
    return <StudioMaker key={pick} node={null} kind={kind} generator={generatorOf(kind)!} allowed={allowed} nodes={nodes} active={active} />;
}

/**
 * Studio's keys: undo and redo of the patch's history, the canvas's own
 * handler (a picture made, a reference added, a setting changed here is a
 * step back away). The field keeps its own undo while typing.
 */
const STUDIO_KEYS: BindingSet = { id: 'studio', scope: 'surface', surface: 'studio', entries: [...HISTORY_ENTRIES] };

/** The surface. `visible` while it shows or leaves; `active` while it is the one in use. */
export default function StudioSurface({ active, visible, transition }: { active: boolean; visible: boolean; transition?: 'in' | 'out' }) {
    useBindingSet(STUDIO_KEYS);
    return <section
        className={`studio${transition ? ` surface-transition-${transition}` : ''}`}
        data-surface-root="studio"
        data-keymap-surface="studio"
        tabIndex={-1}
        role="region"
        aria-label="Studio"
        hidden={!visible}
        inert={!active ? true : undefined}
        aria-hidden={!active}
    >
        <StudioContent active={active} />
    </section>;
}
