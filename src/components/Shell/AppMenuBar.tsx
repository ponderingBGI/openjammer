/**
 * AppMenuBar — File / Edit / View, the three ghost triggers at the head of the
 * topbar.
 *
 * This is what remains of the old floating toolbar pill once the transport moved
 * into the {@link TransportPill} and the status cluster moved to the topbar's
 * right: the document verbs, and nothing else. Every shortcut keycap is read
 * from the LIVE keymap, so a rebound key is never advertised wrong.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useGraphStore } from '../../store/graphStore';
import { useCanvasStore } from '../../store/canvasStore';
import { DropdownMenu, type MenuItemOrSeparator } from '../Toolbar/DropdownMenu';
import { keyComboToString, useKeybindingsStore } from '../../store/keybindingsStore';
import { Button, Callout } from '@openjammer/oj-ui';
import { useConfirmFocus } from './confirmFocus';
import { saveProjectNow } from './saveProjectNow';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';
import { oneAtATime } from '../../core/oneAtATime';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useDesktopOldSong } from '../../core/desktopOldSongStore';
import { desktopProjects, exportDesktopProject, openRecentDesktopProject, type DesktopProjects } from '../../core/desktopBridge';
import { useImportReport } from '../Dialogs/importReportStore';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { LazyDialog } from '../Dialogs/LazyDialog';
import { retryableLazy } from '../Dialogs/retryableLazy';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { useCoreLive } from '../../core/coreLiveStore';
import { toggleLoopers, useLoopers } from '../../core/coreLoopers';
import { askDesktopProjectOrSay, requestNewProject } from './newProjectDialog';

// The import report is read only after an import, the relink sheet only on the
// core: both load when first needed, not with the page (the entry chunk stays
// under the build's 900 kB limit). A load that fails stays in the dialog.
const importReportDialog = retryableLazy(() =>
    import('../Dialogs/ImportReportDialog').then((m) => ({ default: m.ImportReportDialog })),
);
const coreRelinkDialog = retryableLazy(() =>
    import('../Dialogs/CoreRelinkDialog').then((m) => ({ default: m.CoreRelinkDialog })),
);

/**
 * A question the menu bar has to ask before it does something irreversible.
 *
 * Never a native `confirm()`. That dialog blocks the main thread, cannot be
 * styled or Escaped like the rest of the app, and — the reason it matters here —
 * rips the keyboard away from an instrument that may be sounding. This is the
 * same in-UI grammar Settings uses: a Callout carrying `role="alertdialog"`,
 * two real Buttons, the safe one first and the focused one.
 */
interface MenuConfirm {
    /** Identity, so swapping one question for another remounts the dialog. */
    id: string;
    tone: 'danger' | 'info';
    title: string;
    body: string;
    /** The word on the consequential button — always a verb, never "OK". */
    confirmLabel: string;
    confirmVariant: 'danger' | 'primary';
    onConfirm: () => void;
    /** Cancel and Escape both land here — a question asked must always answer. */
    onCancel?: () => void;
}

export function AppMenuBar() {
    const fileInputRef = useRef<HTMLInputElement>(null);

    /*
     * The one in-UI confirm this bar can raise. `DropdownMenu` closes on
     * activation without restoring focus, so the dialog takes focus on open and
     * hands it back to the File trigger on close — never to `<body>`.
     */
    const [confirming, setConfirming] = useState<MenuConfirm | null>(null);
    const menusRef = useRef<HTMLDivElement>(null);
    const confirmCancelRef = useRef<HTMLButtonElement>(null);
    useConfirmFocus(
        confirming !== null,
        confirmCancelRef,
        () => menusRef.current?.querySelector<HTMLElement>('.dropdown-trigger') ?? null,
    );

    const nodes = useGraphStore((s) => s.nodes);
    const clearGraph = useGraphStore((s) => s.clearGraph);
    const deleteSelected = useGraphStore((s) => s.deleteSelected);

    const zoom = useCanvasStore((s) => s.zoom);
    const resetView = useCanvasStore((s) => s.resetView);
    const zoomTo = useCanvasStore((s) => s.zoomTo);
    const ghostMode = useCanvasStore((s) => s.ghostMode);
    const toggleGhostMode = useCanvasStore((s) => s.toggleGhostMode);
    const customBindings = useKeybindingsStore((s) => s.customBindings);
    const shortcutFor = (actionId: string) => {
        void customBindings;
        const binding = useKeybindingsStore.getState().getBinding(actionId);
        return binding ? keyComboToString(binding) : undefined;
    };

    // The desktop app: a project is a folder
    // the app serves with `oj serve`, chosen in the system's folder chooser.
    const desktopCore = inDesktopCore();
    // The engine in the page (`?core=web`): its projects are the page's own, saved as they are edited.
    const webCore = inWebCore();
    const webActions = useWebProject((s) => s.actions);
    const webRecent = useWebProject((s) => s.recent);
    const webOldSong = useWebProject((s) => s.oldSong);
    // The old desktop app's last canvas, not brought onto the core yet (`desktopOldSong.ts`).
    const desktopOldSong = useDesktopOldSong((s) => s.waiting);
    const webExamples = useWebProject((s) => s.examples);
    const askProject = askDesktopProjectOrSay;
    // The File menu imports old projects into the served patch and exports the
    // patch as a core project folder.
    const importReportName = useImportReport((s) => s.report?.name ?? null);
    const closeImportReport = useImportReport((s) => s.close);
    const relinkOpen = useCoreRelink((s) => s.open);
    const closeRelink = useCoreRelink((s) => s.close);
    const servedPatch = useCoreRuntime((s) => s.engine?.patch);
    // The app records a project as recent when it runs (before it says so), so the list is read again then.
    const engineState = useCoreRuntime((s) => s.engine?.state);
    const missingSamples = useCoreLive((s) => s.missing.size);
    // What the desktop app remembers of the projects it served (Recent, Close).
    const [desktopList, setDesktopList] = useState<DesktopProjects | null>(null);
    useEffect(() => {
        if (!desktopCore) return;
        let live = true;
        desktopProjects()
            .then((list) => { if (live) setDesktopList(list); })
            .catch(() => { if (live) setDesktopList(null); });
        return () => { live = false; };
    }, [desktopCore, servedPatch, engineState]);
    // The browser export opens a folder picker, which must come within the
    // click's gesture: have its module in hand before the click. A head start
    // that fails is no error yet: the export imports it again, and says so.
    useEffect(() => {
        if (!desktopCore) void import('../../core/coreExport').catch(() => {});
    }, [desktopCore]);

    // Loopers. The transport GESTURE plays the song when one exists, so this
    // stays reachable here. Each looper holds itself: the label says whether one is held now.
    const coreLoopers = useLoopers();
    const pauseCoreLoopers = useCallback(() => {
        const session = useCoreRuntime.getState().binding?.session;
        if (!session) return;
        void toggleLoopers(session).then((refused) => {
            if (refused.length) toast.error('A looper did not take it', { description: refused.join('; ') });
        });
    }, []);

    // Export the served patch as a core project folder.
    const exportCore = useCallback(async () => {
        try {
            // What a plugin holds beyond its parameters is in the patch only once
            // it is asked for (as Save does): ask before anything is copied, and
            // say which plugins did not answer, so an export never reads as
            // whole when it is not.
            const keepPlugins = async (): Promise<string> => {
                const { savePluginStates } = await import('../../core/corePlugins');
                const { failed, unreachable } = await savePluginStates();
                if (unreachable) return ' The engine is not connected, so plugin settings changed since the last save are not in it.';
                return failed.length
                    ? ` The settings of ${failed.map((f) => f.node).join(', ')} could not be saved first, so the export holds their last saved ones.`
                    : '';
            };
            if (desktopCore) {
                const unkept = await keepPlugins();
                const folder = await exportDesktopProject();
                if (!folder) return;
                if (unkept) toast.warning('Project exported, except some plugin settings', { description: `${folder}.${unkept}` });
                else toast.success('Project exported', { description: folder });
                return;
            }
            const session = useCoreRuntime.getState().binding?.session;
            if (!session || session.status !== 'live') {
                toast.error('The engine is not connected, so there is nothing to export yet.');
                return;
            }
            // Loaded when the menu bar mounted on the core, so this resolves at once
            // and the picker still opens inside the click's gesture.
            const { collectProject, downloadProjectFile, folderPicker, freeFolderName, writeProjectFolder } = await import('../../core/coreExport');
            const picker = folderPicker();
            // The picker opens first, while the click still counts as the person's gesture.
            const parent = picker ? await picker({ mode: 'readwrite', id: 'oj-export' }) : null;
            // Never over an earlier export: `OpenJammer patch 2` beside it, its patch named to match.
            const name = parent ? await freeFolderName(parent, 'OpenJammer patch') : 'OpenJammer patch';
            const unkept = await keepPlugins();
            const project = await collectProject(session, name);
            const lacking = (project.missing.length
                ? ` ${project.missing.length} sample${project.missing.length === 1 ? ' was' : 's were'} not on the engine and ${project.missing.length === 1 ? 'is' : 'are'} not included.`
                : '') + unkept;
            if (parent) {
                await writeProjectFolder(parent, name, project);
                const song = project.files.some((file) => file.path.endsWith('.oj.song')) ? ', its song' : '';
                toast.success('Patch folder exported', { description: `“${name}” holds the patch, its layout${song} and its samples.${lacking}` });
                return;
            }
            // No folder chooser in this browser: the patch and its layout as files.
            const texts = project.files.filter((file) => !file.path.includes('/'));
            for (const file of texts) downloadProjectFile(file);
            const blobs = project.files.length - texts.length;
            toast.success('Patch exported', {
                description: blobs
                    ? `This browser cannot write a folder, so the ${blobs} sample${blobs === 1 ? '' : 's'} it plays stayed behind. Chrome or Edge exports them too.${lacking}`
                    : `Downloaded the patch, its layout and its song, if it has one.${lacking}`,
            });
        } catch (err) {
            if ((err as DOMException).name === 'AbortError') return;
            console.error('Failed to export the patch:', err);
            toast.error(`Failed to export the patch: ${(err as Error).message}`);
        }
    }, [desktopCore]);
    // Two exports at once would pick the same free folder name.
    const handleExportCore = useMemo(() => {
        const once = oneAtATime(exportCore);
        return () => void once();
    }, [exportCore]);

    // Import workflow
    const handleImport = useCallback(() => {
        fileInputRef.current?.click();
    }, []);

    const handleImportDesktopOldSong = useCallback(async () => {
        const binding = useCoreRuntime.getState().binding;
        if (!binding || binding.session.status !== 'live') {
            toast.error('The engine is not connected yet. Import again once it plays.');
            return;
        }
        try {
            const { desktopOldSongParts, importOldSongOnDesktop } = await import('../../core/desktopOldSong');
            await importOldSongOnDesktop(binding, await desktopOldSongParts());
        } catch (err) {
            console.error('Failed to import the old song:', err);
            toast.error('The old song could not be imported', { description: (err as Error).message });
        }
    }, []);

    const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        // An old workflow or project file, read into the served patch as one
        // step of undo; the report says what came and what could not.
        e.target.value = '';
        const binding = useCoreRuntime.getState().binding;
        if (!binding || binding.session.status !== 'live') {
            toast.error('The engine is not connected yet. Import again once it plays.');
            return;
        }
        try {
            const [{ importIntoCore }, text] = await Promise.all([import('../../core/coreImport'), file.text()]);
            const report = await importIntoCore(binding, text);
            await binding.idle();
            // Bring what came into view, with what was there.
            const bounds = useGraphStore.getState().getNodesBounds();
            if (bounds) useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
            useImportReport.getState().show(report);
        } catch (err) {
            console.error('Failed to import the project:', err);
            toast.error(`${file.name} could not be imported`, { description: (err as Error).message });
        }
    }, []);

    // New Canvas — the project-less workflow: just clears the canvas.
    const handleNew = useCallback(() => {
        if (nodes.size === 0) {
            clearGraph();
            resetView();
            return;
        }
        setConfirming({
            id: 'new-canvas',
            tone: 'danger',
            title: 'Clear this canvas?',
            // Named for the canvas, and scoped to it — so it has to say that the
            // song is not part of the deal, or "New Canvas" quietly means two
            // different things depending on which surface you were looking at.
            body: `${nodes.size} node${nodes.size === 1 ? '' : 's'} and every cable between them go. Ctrl+Z will not bring them back. Your song keeps its tracks and clips — File ▸ New Project… starts both over.`,
            confirmLabel: 'Clear canvas',
            confirmVariant: 'danger',
            onConfirm: () => {
                clearGraph();
                resetView();
            },
        });
    }, [nodes.size, clearGraph, resetView]);

    // In the desktop app this asks the app (`requestNewProject`).
    const handleNewProject = useCallback(() => requestNewProject(), []);

    // Zoom controls
    const handleZoomIn = useCallback(() => zoomTo(zoom * 1.2), [zoom, zoomTo]);
    const handleZoomOut = useCallback(() => zoomTo(zoom / 1.2), [zoom, zoomTo]);
    const handleResetView = useCallback(() => resetView(), [resetView]);

    // Detect platform for shortcut display
    const isMac = typeof navigator !== 'undefined' && navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const cmdKey = isMac ? '⌘' : 'Ctrl';

    // The desktop app's recent projects on the core: those it served, not the one it serves now.
    const desktopRecentItems: MenuItemOrSeparator[] = (() => {
        const others = (desktopList?.recent ?? []).filter((project) => project.patch !== servedPatch);
        if (others.length === 0) return [{ id: 'no-recent', label: '(No recent projects)', disabled: true, onClick: () => {} }];
        return others.map((project) => ({
            id: `recent-${project.patch}`,
            label: project.name,
            onClick: () => {
                openRecentDesktopProject(project.patch).catch((err: unknown) => {
                    toast.error('The project could not be opened', { description: err instanceof Error ? err.message : String(err) });
                });
            },
        }));
    })();
    // Close is offered while the app serves anything but the default project.
    const desktopCanClose = desktopCore && !!servedPatch && !!desktopList && servedPatch !== desktopList.default;

    const webRecentItems: MenuItemOrSeparator[] = webRecent.length > 0
        ? webRecent.map((project) => ({
            id: `recent-${project.id}`,
            label: project.name,
            onClick: () => { void webActions?.open(project.id).catch((err: unknown) => console.warn(`[core] ${project.name} did not open:`, err)); },
        }))
        : [{ id: 'no-recent', label: '(No recent projects)', disabled: true, onClick: () => {} }];

    // Menu definitions
    const fileMenuItems: MenuItemOrSeparator[] = webCore ? [
        // The engine in the page: no folders and no Save; every edit is kept as it is made.
        ...(webActions ? [
            {
                id: 'new-project',
                label: 'New Project',
                shortcut: `${cmdKey}+Shift+N`,
                onClick: handleNewProject,
            },
            ...(webExamples.length ? [{
                id: 'new-from-example',
                label: 'New from Example',
                submenu: webExamples.map((name) => ({
                    id: `example-${name}`,
                    label: name[0]!.toUpperCase() + name.slice(1),
                    onClick: () => { void webActions.createFrom(name).catch((err: unknown) => console.warn(`[core] the example ${name} did not open:`, err)); },
                })),
            }] : []),
            { type: 'separator' as const },
            {
                id: 'recent-projects',
                label: 'Recent Projects',
                submenu: webRecentItems,
            },
            ...(webOldSong ? [{
                id: 'import-old-song',
                label: 'Import Old Song',
                onClick: () => { void webActions.importOld().catch((err: unknown) => console.warn('[core] the old song was not brought in:', err)); },
            }] : []),
            { type: 'separator' as const },
        ] as MenuItemOrSeparator[] : []),
        {
            id: 'export',
            label: 'Export Patch Folder...',
            onClick: handleExportCore,
        },
    ] : [
        // Desktop on the core: the app serves a project folder.
        ...(desktopCore ? [
            {
                id: 'new-project',
                label: 'New Project...',
                shortcut: `${cmdKey}+Shift+N`,
                onClick: handleNewProject,
            },
            {
                id: 'open-project',
                label: 'Open Project Folder...',
                shortcut: `${cmdKey}+Shift+O`,
                onClick: () => askProject('open'),
            },
            {
                id: 'open-default-project',
                label: 'Open Default Project',
                onClick: () => askProject('default'),
            },
            ...(desktopCanClose ? [{
                id: 'close-project',
                label: 'Close Project',
                // Closing goes back to the default project: the app always serves one.
                onClick: () => askProject('default'),
            }] : []),
            { type: 'separator' as const },
            {
                id: 'recent-projects',
                label: 'Recent Projects',
                submenu: desktopRecentItems,
            },
            ...(desktopOldSong ? [{
                id: 'import-old-song',
                label: 'Import Old Song',
                onClick: handleImportDesktopOldSong,
            }] : []),
        ] as MenuItemOrSeparator[] : []),
        /*
         * Save is ALWAYS here. It used to render only once a project folder was
         * already open, so the first-run File menu had no Save in it at all and
         * a stranger concluded — correctly, from what they could see — that the
         * app had no save (FH-1 F12). Without a project it opens the dialog that
         * makes one and writes this song into it; the affordance is discoverable
         * before it is usable, which is the point.
         */
        {
            id: 'save-project',
            label: 'Save Project',
            shortcut: `${cmdKey}+S`,
            onClick: saveProjectNow,
        },
        { type: 'separator' as const },
        // File-based workflow (project-less): new canvas, import/export workflow JSON
        {
            id: 'new',
            label: 'New Canvas',
            onClick: handleNew,
        },
        {
            id: 'import',
            label: 'Import Workflow...',
            onClick: handleImport,
        },
        {
            // NOT Ctrl+S. It used to claim the shortcut in a non-Chromium
            // browser, which was already false — `file.save` never reached the
            // exporter — and is now doubly so: Ctrl+S has its own honest answer.
            id: 'export',
            label: 'Export Patch Folder...',
            onClick: handleExportCore,
        },
        // Samples the served patch plays whose bytes are not beside it.
        ...(missingSamples > 0 ? [{
            id: 'relink-samples',
            label: `Find Missing Samples (${missingSamples})...`,
            onClick: () => useCoreRelink.getState().show(),
        }] : []),
    ];

    const editMenuItems: MenuItemOrSeparator[] = [
        {
            id: 'undo',
            label: 'Undo',
            shortcut: shortcutFor('edit.undo'),
            onClick: () => useGraphStore.getState().undo(),
        },
        {
            id: 'redo',
            label: 'Redo',
            shortcut: shortcutFor('edit.redo'),
            onClick: () => useGraphStore.getState().redo(),
        },
        { type: 'separator' },
        {
            id: 'delete',
            label: 'Delete Selected',
            shortcut: shortcutFor('edit.delete') ?? 'Del',
            onClick: deleteSelected,
        },
    ];

    // Help panel toggle
    const handleToggleHelp = useCallback(() => {
        window.dispatchEvent(new CustomEvent('openjammer:toggle-help'));
    }, []);

    const viewMenuItems: MenuItemOrSeparator[] = [
        // The library is the project's samples, opened over the canvas.
        {
            id: 'core-library',
            label: 'Library',
            onClick: () => useCoreLibraryPanel.getState().toggle(),
        },
        { type: 'separator' },
        {
            id: 'zoom-in',
            label: 'Zoom In',
            shortcut: shortcutFor('view.zoomIn'),
            onClick: handleZoomIn,
        },
        {
            id: 'zoom-out',
            label: 'Zoom Out',
            shortcut: shortcutFor('view.zoomOut'),
            onClick: handleZoomOut,
        },
        {
            id: 'reset-view',
            label: 'Reset View',
            shortcut: shortcutFor('view.resetView'),
            onClick: handleResetView,
        },
        { type: 'separator' },
        {
            id: 'ghost-mode',
            label: ghostMode ? '✓ Ghost Mode' : 'Ghost Mode',
            shortcut: shortcutFor('view.ghostMode') ?? 'W',
            onClick: toggleGhostMode,
        },
        {
            id: 'pause-continuous',
            // Space plays the SONG when one exists, so the looper hold needs its
            // own door. Named for what it does, not for what it used to be bound to.
            label: coreLoopers.held > 0 ? 'Resume loopers' : 'Pause loopers',
            disabled: coreLoopers.count === 0,
            onClick: pauseCoreLoopers,
        },
        { type: 'separator' },
        {
            id: 'help',
            label: 'Help',
            shortcut: '?',
            onClick: handleToggleHelp,
        },
    ];

    return (
        <div className="oj-topbar__menus" ref={menusRef}>
            <DropdownMenu label="File" items={fileMenuItems} />
            <DropdownMenu label="Edit" items={editMenuItems} />
            <DropdownMenu label="View" items={viewMenuItems} />

            {confirming && (
                <Callout
                    key={confirming.id}
                    variant={confirming.tone}
                    title={confirming.title}
                    className="oj-menu-confirm"
                    role="alertdialog"
                    aria-label={confirming.title}
                    onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        event.stopPropagation();
                        confirming.onCancel?.();
                        setConfirming(null);
                    }}
                >
                    <p className="oj-menu-confirm__body">{confirming.body}</p>
                    <div className="oj-menu-confirm__actions">
                        <Button
                            ref={confirmCancelRef}
                            variant="secondary"
                            data-autofocus="true"
                            onClick={() => { confirming.onCancel?.(); setConfirming(null); }}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant={confirming.confirmVariant}
                            onClick={() => {
                                const pending = confirming;
                                setConfirming(null);
                                pending.onConfirm();
                            }}
                        >
                            {confirming.confirmLabel}
                        </Button>
                    </div>
                </Callout>
            )}

            {/* What an import of an old project brought, and what it could not. */}
            {importReportName !== null && (
                <LazyDialog dialog={importReportDialog} title={`Imported ${importReportName}`} onClose={closeImportReport} />
            )}
            {relinkOpen && (
                <LazyDialog dialog={coreRelinkDialog} title="Missing samples" onClose={closeRelink} />
            )}

            {/* Hidden File Input */}
            <input
                ref={fileInputRef}
                type="file"
                accept=".json,.openjammer"
                onChange={handleFileChange}
                className="file-input-hidden"
            />
        </div>
    );
}
