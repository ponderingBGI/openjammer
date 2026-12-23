import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Callout, Chip, CodeBlock, Input, List, ListRow, Modal, PanelHeader, ProgressBar, SegmentedControl, Spinner, StatusPill } from '@openjammer/oj-ui';
import { PLUGIN_FAMILIES, type PluginFamily } from '../../engine/pluginFamily';
import { useGraphStore } from '../../store/graphStore';
import { useBindingSet, useModalKeymap } from '../../keymap/useKeymap';
import './PluginsPanel.css';
import { browserActionWord, defaultBrowserFamilies, familiesOf, filterBrowserItems, type BrowserContext, type BrowserItem, type BrowserSource } from './browserModel';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { scanPlugins, useCorePlugins } from '../../core/corePlugins';
import { useCanvasStore } from '../../store/canvasStore';
import { coreBrowserItems } from './coreBrowser';
import { useAddons } from '../../core/addons';
import { KIND_DRAG_TYPE } from '../../core/nodeKeys';

/** The input a single chosen sound wire leads to: where Insert puts a plugin. */
function chosenSoundWire(): string | null {
    const { selectedConnectionIds, connections } = useGraphStore.getState();
    if (selectedConnectionIds.size !== 1) return null;
    const [id] = selectedConnectionIds;
    return connections.get(id!)?.type === 'audio' ? id! : null;
}

/** Where the middle of the canvas is, in canvas units: where Add puts a node. */
function canvasMiddle(): { x: number; y: number } {
    const { canvasRect, screenToCanvas } = useCanvasStore.getState();
    const width = canvasRect.width || window.innerWidth;
    const height = canvasRect.height || window.innerHeight;
    const at = screenToCanvas({ x: canvasRect.left + width / 2, y: canvasRect.top + height / 2 });
    return { x: Math.round(at.x - 100), y: Math.round(at.y - 60) };
}

/**
 * The middle of the canvas, stepped down and to the right past nodes that
 * already sit there: adding several in a row fans them out instead of
 * stacking each on the last.
 */
function freeMiddle(): { x: number; y: number } {
    const nodes = [...useGraphStore.getState().nodes.values()];
    let at = canvasMiddle();
    for (let step = 0; step < 12 && nodes.some((node) => Math.abs(node.position.x - at.x) < 40 && Math.abs(node.position.y - at.y) < 40); step++) {
        at = { x: at.x + 48, y: at.y + 48 };
    }
    return at;
}

/**
 * What the Browser opens for. There are no tracks to give a voice ("Use"),
 * and a sound wire that is chosen when it opens is where Insert puts what is
 * picked.
 */
function contextFor(asked: BrowserContext, wire: string | null): BrowserContext {
    return wire ? 'insert' : asked === 'pick' ? 'browse' : asked;
}

interface QuarantineEntry { path: string; reason: string; crash_count: number; benched: boolean }

export function PluginsPanel({ initiallyOpen = false, context = 'browse' }: { initiallyOpen?: boolean; context?: BrowserContext }) {
    const [open, setOpen] = useState(initiallyOpen);
    // The first open comes before this panel listened: its context is read once here.
    const [insertWire, setInsertWire] = useState<string | null>(chosenSoundWire);
    const [browserContext, setBrowserContext] = useState(() => contextFor(context, insertWire));
    const [quarantineOpen, setQuarantineOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [source, setSource] = useState<BrowserSource>('all');
    const [families, setFamilies] = useState<PluginFamily[]>(() => defaultBrowserFamilies(browserContext));
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [focused, setFocused] = useState(0);
    const searchRef = useRef<HTMLInputElement>(null);
    // The list is the engine's kinds, and a scan is the engine's.
    // A page runs no plugin of the computer and scans nothing: what would ask for that is not shown.
    const inPage = inWebCore();
    const coreSession = useCoreRuntime((state) => state.binding?.session ?? null);
    const coreScan = useCorePlugins((state) => state.scan);
    const [coreKinds, setCoreKinds] = useState(() => (coreSession ? [...coreSession.kinds.values()] : []));
    const [dragging, setDragging] = useState(false);
    useEffect(() => {
        if (!coreSession) return;
        setCoreKinds([...coreSession.kinds.values()]);
        return coreSession.on('loaded', (snapshot) => setCoreKinds([...snapshot.kinds.values()]));
    }, [coreSession]);
    const contextOnCore = useCallback((asked: BrowserContext): BrowserContext => {
        const wire = chosenSoundWire();
        setInsertWire(wire);
        return contextFor(asked, wire);
    }, []);

    const close = useCallback(() => setOpen(false), []);
    useModalKeymap('plugins', open, useMemo(() => [{ actionId: 'panel.plugins', run: () => { close(); return true; } }], [close]));
    // As an open asked for by event: a sound wire chosen now is where Insert puts what is picked.
    useBindingSet(useMemo(() => ({ id: 'plugins-toggle-mounted', scope: 'global' as const, entries: [{ actionId: 'panel.plugins', run: () => {
        const next = contextOnCore('browse');
        setBrowserContext(next);
        setFamilies(defaultBrowserFamilies(next));
        setOpen((value) => !value);
        return true;
    } }] }), [contextOnCore]));

    useEffect(() => {
        const onOpen = (event: Event) => {
            const detail = (event as CustomEvent<{ context?: BrowserContext }>).detail;
            const next = contextOnCore(detail?.context ?? 'browse');
            setBrowserContext(next);
            setFamilies(defaultBrowserFamilies(next));
            // The list comes first each time; what sat out is one press away in the footer.
            setQuarantineOpen(false);
            setOpen(true);
        };
        window.addEventListener('openjammer:toggle-plugins', onOpen);
        window.addEventListener('openjammer:open-browser', onOpen);
        return () => { window.removeEventListener('openjammer:toggle-plugins', onOpen); window.removeEventListener('openjammer:open-browser', onOpen); };
    }, [contextOnCore]);

    const choose = useCallback((item: BrowserItem) => {
        const binding = useCoreRuntime.getState().binding;
        if (!binding || !item.coreKind) return;
        const kind = item.coreKind;
        const wire = browserContext === 'insert' ? insertWire : null;
        close();
        void (wire ? binding.insertKind(kind, wire) : binding.addKind(kind, freeMiddle())).then((id) => {
            if (!id) return;
            useGraphStore.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
            window.dispatchEvent(new CustomEvent('openjammer:browser-chosen', { detail: { context: browserContext, item } }));
            toast.success(`${wire ? 'Inserted' : 'Added'} ${item.name}`);
        });
    }, [browserContext, close, insertWire]);

    const scan = useCallback(async () => {
        if (inPage) return;
        void scanPlugins();
    }, [inPage]);
    useEffect(() => { if (open) void scan(); }, [open, scan]);
    useEffect(() => { if (open) queueMicrotask(() => searchRef.current?.focus()); }, [open]);

    const addons = useAddons((state) => state.addons);
    const searching = query.trim() !== '';
    // `addons`: what is on changed.
    const items = useMemo(() => addons && coreBrowserItems(coreKinds, browserContext).filter((item) => !item.off || searching), [addons, browserContext, coreKinds, searching]);
    const isScanning = coreScan.running;
    const shownQuarantine: QuarantineEntry[] = (coreScan.result?.leftOut ?? []).map((entry) => ({ path: entry.file, reason: entry.why, crash_count: 1, benched: true }));
    const pluginCount = items.filter((item) => item.source === 'installed').length;
    const coreScanError = coreScan.result && !coreScan.result.ok ? coreScan.result.failed ?? 'the engine did not scan' : null;
    const retry = (path?: string) => void scanPlugins(path ?? 'all');
    const visible = useMemo(() => filterBrowserItems(items, query, source, families), [families, items, query, source]);
    const availableFamilies = useMemo(() => PLUGIN_FAMILIES.filter((family) => items.some((item) => familiesOf(item).includes(family))), [items]);
    const action = browserActionWord(browserContext);

    const onListKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === '/') { event.preventDefault(); searchRef.current?.focus(); return; }
        if (event.key === 'ArrowDown') { event.preventDefault(); setFocused((value) => Math.min(visible.length - 1, value + 1)); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setFocused((value) => Math.max(0, value - 1)); }
        else if (event.key === 'Enter' && visible[focused]) choose(visible[focused]);
        else if (event.key === ' ' && visible[focused]) { event.preventDefault(); setExpandedId((id) => id === visible[focused]!.id ? null : visible[focused]!.id); }
    };

    // The honest empty state depends on WHY the list is empty: a filtered search
    // that matched nothing, or a scan that genuinely found none.
    const emptyState = (() => {
        if (visible.length > 0) return null;
        if (isScanning) return null;
        if (query.trim() || families.length > 0 || source !== 'all') {
            return (
                <Callout variant="info" title="Nothing matches that">
                    Try fewer letters, or clear the family and source filters.
                </Callout>
            );
        }
        return (
            <Callout variant="info" title={browserContext === 'insert' ? 'Nothing here goes on a sound wire' : 'No plugins found'}>
                {browserContext === 'insert' ? 'Choose a node instead of the wire to add something else.' : inPage ? 'Plugins run in the desktop app.' : 'Install a CLAP or VST3 plugin, then Re-scan.'}
            </Callout>
        );
    })();

    return (
        <Modal open={open} onClose={close} ariaLabel="Browser" align="top" size="auto">
            <div className={`plugin-browser plugin-browser--${browserContext}${dragging ? ' is-dragging-out' : ''}`}>
                <PanelHeader
                    title="Browser"
                    onClose={close}
                    actions={inPage ? undefined : (
                        <Button variant="ghost" disabled={isScanning} onClick={() => void scan()}>
                            {isScanning ? <><Spinner size={14} /> Scanning…</> : 'Re-scan'}
                        </Button>
                    )}
                />
                <div className="plugin-browser__search">
                    <Input ref={searchRef} data-autofocus="true" type="search" aria-label="Search plugins" placeholder="Search sounds and effects…" value={query} onChange={(event) => { setQuery(event.target.value); setFocused(0); }} />
                    {inPage ? null : <SegmentedControl aria-label="Plugin source" className="plugin-browser__source" value={source} options={[{ value: 'all', label: 'All' }, { value: 'built-in', label: 'Built-in' }, { value: 'installed', label: 'Installed' }]} onChange={setSource} />}
                </div>
                <div className="plugin-browser__families" role="group" aria-label="Plugin families">
                    {availableFamilies.map((family) => (
                        <Chip
                            key={family}
                            role="button"
                            tabIndex={0}
                            className="plugin-browser__family"
                            pressed={families.includes(family)}
                            aria-pressed={families.includes(family)}
                            onClick={() => setFamilies((current) => current.includes(family) ? current.filter((value) => value !== family) : [...current, family])}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    setFamilies((current) => current.includes(family) ? current.filter((value) => value !== family) : [...current, family]);
                                }
                            }}
                        >
                            {family}
                        </Chip>
                    ))}
                </div>
                <div className="plugin-browser__results oj-scroll">
                    {!inPage && coreScanError && <Callout variant="danger" title="Scan failed">{coreScanError}</Callout>}
                    {browserContext === 'insert' && <p className="plugin-browser__context">Goes on the chosen wire, between its two nodes.</p>}
                    {emptyState}
                    <List role="listbox" aria-label="Sounds and effects" className="plugin-browser__list" tabIndex={0} onKeyDown={onListKeyDown}>
                        {visible.map((item, index) => (
                            <div key={item.id} className="plugin-browser__entry">
                                <ListRow
                                    draggable={Boolean(item.coreKind)}
                                    onDragStart={item.coreKind ? (event: React.DragEvent) => {
                                        event.dataTransfer.setData(KIND_DRAG_TYPE, item.coreKind!);
                                        event.dataTransfer.effectAllowed = 'copy';
                                        setDragging(true);
                                    } : undefined}
                                    onDragEnd={item.coreKind ? (event: React.DragEvent) => {
                                        setDragging(false);
                                        // Dropped on the canvas: the node is there, and the Browser has done its job.
                                        if (event.dataTransfer.dropEffect !== 'none') close();
                                    } : undefined}
                                    title={item.coreKind ? `${action} ${item.name}, or drag it onto the canvas` : undefined}
                                    className={`plugin-browser__row${item.benched ? ' is-benched' : ''}${item.off ? ' is-off' : ''}`}
                                    role="option"
                                    aria-selected={index === focused}
                                    aria-label={[item.name, item.vendor, item.format, item.benched ? 'benched' : ''].filter(Boolean).join(', ')}
                                    selected={index === focused}
                                    onMouseEnter={() => setFocused(index)}
                                    onClick={() => choose(item)}
                                    actions={
                                        <Button variant={item.benched ? 'secondary' : 'node'} onClick={(event) => { event.stopPropagation(); choose(item); }}>
                                            {item.benched ? 'Un-bench' : action}
                                        </Button>
                                    }
                                >
                                    <span className="plugin-browser__identity">
                                        <strong>{item.name}</strong>
                                        <span className="plugin-browser__meta">
                                            <span className="plugin-browser__vendor">{item.vendor}</span>
                                            {item.family && <Chip>{item.family}</Chip>}
                                            {item.format && <Chip>{item.format}</Chip>}
                                            {/* State is shown only when there IS one. A green
                                                "Ready" on every healthy row is decoration, and
                                                decoration in a state colour is exactly what the
                                                Signal-Not-Brand rule forbids. */}
                                            {item.benched && (
                                                <StatusPill status="warn" className="plugin-browser__status-text">
                                                    {item.reliability ?? 'Sat out after a crash'}
                                                </StatusPill>
                                            )}
                                            {!item.benched && item.reliability && (
                                                <StatusPill status="warn" className="plugin-browser__status-text">
                                                    {item.reliability}
                                                </StatusPill>
                                            )}
                                        </span>
                                    </span>
                                </ListRow>
                                {expandedId === item.id && (
                                    <div className="plugin-browser__detail">
                                        <span>{item.detail ?? (item.descriptor ? `${item.descriptor.ports.audio_in}→${item.descriptor.ports.audio_out} ch · ${item.descriptor.param_count} params` : 'OpenJammer built-in')}</span>
                                        {item.path && <CodeBlock text={item.path} />}
                                    </div>
                                )}
                            </div>
                        ))}
                    </List>
                </div>
                {quarantineOpen && (
                    <section className="plugin-browser__quarantine" aria-label="Plugins that sat out">
                        <Callout variant="warning" title={`${shownQuarantine.length} plugin${shownQuarantine.length === 1 ? '' : 's'} sat out this scan`}>
                            They crashed while being read and were skipped. Nothing else was affected.
                        </Callout>
                        <div className="plugin-browser__quarantine-actions">
                            <Button variant="secondary" disabled={isScanning} onClick={() => retry()}>Try them again</Button>
                        </div>
                        <List role="list" aria-label="Quarantined plugins">
                            {shownQuarantine.map((entry) => (
                                <ListRow
                                    key={entry.path}
                                    className="plugin-browser__quarantine-row"
                                    actions={<Button variant="ghost" disabled={isScanning} onClick={() => retry(entry.path)}>Try again</Button>}
                                >
                                    <span className="plugin-browser__quarantine-name">{entry.path.split(/[\\/]/).pop()}</span>
                                    <StatusPill status="bad" className="plugin-browser__quarantine-reason">
                                        {entry.reason}
                                    </StatusPill>
                                </ListRow>
                            ))}
                        </List>
                    </section>
                )}
                <footer className="plugin-browser__status">
                    <span>{inPage
                        ? `${items.length} kinds. Drag one onto the canvas, or ${action}.`
                        : isScanning ? `Looking for plugins — ${pluginCount} so far.` : `${pluginCount} plugin${pluginCount === 1 ? '' : 's'} and ${items.length - pluginCount} built-in kinds. Drag one onto the canvas, or ${action}.`}</span>
                    {shownQuarantine.length > 0 && (
                        <Button variant="link" onClick={() => setQuarantineOpen((value) => !value)}>
                            {shownQuarantine.length} sat out
                        </Button>
                    )}
                    {isScanning && <ProgressBar indeterminate className="plugin-browser__ruler" aria-label="Scanning plugin folders" />}
                </footer>
            </div>
        </Modal>
    );
}
