/**
 * AppMenuBar — File / Edit / View, the three ghost triggers at the head of the
 * topbar.
 *
 * This is what remains of the old floating toolbar pill once the transport moved
 * into the {@link TransportPill} and the status cluster moved to the topbar's
 * right: the document verbs, and nothing else. Every shortcut keycap is read
 * from the LIVE keymap, so a rebound key is never advertised wrong.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { useGraphStore } from '../../store/graphStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCanvasStore } from '../../store/canvasStore';
import { useInk } from '../../song/ink';
import { registerAll } from '../../store/commandRegistry';
import { useSteps } from '../../steps/view';
import { useHistoryStore } from '../../store/historyStore';
import { showAll } from '../Canvas/showWhole';
import { DropdownMenu, type MenuItemOrSeparator } from '../Toolbar/DropdownMenu';
import { keyComboToString, useKeybindingsStore } from '../../store/keybindingsStore';
import { useBindingSet } from '../../keymap/useKeymap';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';
import { newCanvas } from '../../core/newCanvas';
import { oneAtATime } from '../../core/oneAtATime';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useDesktopOldSong } from '../../core/desktopOldSongStore';
import { exportDesktopProject } from '../../core/desktopBridge';
import { useImportReport } from '../Dialogs/importReportStore';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { useSide } from '../../side/sideStore';
import { LazyDialog } from '../Dialogs/LazyDialog';
import { retryableLazy } from '../Dialogs/retryableLazy';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { useCoreLive } from '../../core/coreLiveStore';
import { toggleLoopers, useLoopers } from '../../core/coreLoopers';
import { askDesktopProjectOrSay, requestNewProject } from './newProjectDialog';
import { useDesktopProjects, useExamples, useOtherProjects } from './otherProjects';

// The import report is read only after an import, the relink sheet only on the
// core: both load when first needed, not with the page (the entry chunk stays
// under the build's 900 kB limit). A load that fails stays in the dialog.
const importReportDialog = retryableLazy(() =>
    import('../Dialogs/ImportReportDialog').then((m) => ({ default: m.ImportReportDialog })),
);
const coreRelinkDialog = retryableLazy(() =>
    import('../Dialogs/CoreRelinkDialog').then((m) => ({ default: m.CoreRelinkDialog })),
);
const sideSplit = retryableLazy(() =>
    import('../Library/SideSplit').then((m) => ({ default: m.SideSplit })),
);

export function AppMenuBar() {
    const fileInputRef = useRef<HTMLInputElement>(null);

    const deleteSelected = useGraphStore((s) => s.deleteSelected);

    const hasChosen = useGraphStore((s) => s.selectedNodeIds.size + s.selectedConnectionIds.size > 0);
    const hasSteps = useSteps((s) => s.keeper !== null);
    const canUndo = useHistoryStore((s) => s.cursor > 0);
    const canRedo = useHistoryStore((s) => s.cursor < s.entries.length);
    const played = useInk((s) => s.phrases.length > 0);
    const hasSong = useArrangementStore((s) => s.arrangement !== null) || played;

    const zoom = useCanvasStore((s) => s.zoom);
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
    const webOldSong = useWebProject((s) => s.oldSong);
    // The old desktop app's last canvas, not brought onto the core yet (`desktopOldSong.ts`).
    const desktopOldSong = useDesktopOldSong((s) => s.waiting);
    const examples = useExamples();
    const others = useOtherProjects();
    const askProject = askDesktopProjectOrSay;
    // The File menu imports old projects into the served patch and exports the
    // patch as a core project folder.
    const importReportName = useImportReport((s) => s.report?.name ?? null);
    const closeImportReport = useImportReport((s) => s.close);
    const relinkOpen = useCoreRelink((s) => s.open);
    const closeRelink = useCoreRelink((s) => s.close);
    const sideOpen = useSide((s) => s.open);
    const closeSide = useSide((s) => s.close);
    const servedPatch = useCoreRuntime((s) => s.engine?.patch);
    const missingSamples = useCoreLive((s) => s.missing.size);
    // What the desktop app remembers of the projects it served (Recent, Close).
    const desktopList = useDesktopProjects();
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
            // What a plugin holds beyond its parameters is in the patch a moment
            // after it changed: ask before anything is copied, and say which
            // plugins did not answer, so an export never reads as whole when it
            // is not.
            const keepPlugins = async (): Promise<string> => {
                const { savePluginStates } = await import('../../core/corePlugins');
                const { failed, unreachable } = await savePluginStates();
                if (unreachable) return ' The engine is not connected, so the newest plugin settings may not be in it.';
                return failed.length
                    ? ` The settings of ${failed.map((f) => f.node).join(', ')} did not come, so the export holds their earlier ones.`
                    : '';
            };
            if (desktopCore) {
                const unkept = await keepPlugins();
                const folder = await exportDesktopProject();
                if (!folder) return;
                if (unkept) toast.warning('Copy saved, except some plugin settings', { description: `${folder}.${unkept}` });
                else toast.success('Copy saved', { description: folder });
                return;
            }
            const session = useCoreRuntime.getState().binding?.session;
            if (!session || session.status !== 'live') {
                toast.error('The engine is not connected, so there is nothing to copy yet.');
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
                toast.success('Copy saved', { description: `“${name}” holds the patch, its layout${song} and its samples.${lacking}` });
                return;
            }
            // No folder chooser in this browser: the patch and its layout as files.
            const texts = project.files.filter((file) => !file.path.includes('/'));
            for (const file of texts) downloadProjectFile(file);
            const blobs = project.files.length - texts.length;
            toast.success('Copy saved', {
                description: blobs
                    ? `This browser cannot write a folder, so the ${blobs} sample${blobs === 1 ? '' : 's'} it plays stayed behind. Chrome or Edge exports them too.${lacking}`
                    : `Downloaded the patch, its layout and its song, if it has one.${lacking}`,
            });
        } catch (err) {
            if ((err as DOMException).name === 'AbortError') return;
            console.error('Failed to save a copy:', err);
            toast.error('The copy was not saved', { description: (err as Error).message });
        }
    }, [desktopCore]);
    // Two exports at once would pick the same free folder name.
    const handleExportCore = useMemo(() => {
        const once = oneAtATime(exportCore);
        return () => void once();
    }, [exportCore]);
    useEffect(() => registerAll([{
        id: 'app.project.copy', title: 'Save a copy', group: 'Projects', aka: ['save as', 'save project', 'download project'],
        targets: ['global'], surfaces: ['palette'], run: handleExportCore,
    }]), [handleExportCore]);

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

    // In the desktop app this asks the app (`requestNewProject`).
    const handleNewProject = useCallback(() => requestNewProject(), []);

    // Zoom controls
    const handleZoomIn = useCallback(() => zoomTo(zoom * 1.2), [zoom, zoomTo]);
    const handleZoomOut = useCallback(() => zoomTo(zoom / 1.2), [zoom, zoomTo]);

    useBindingSet(useMemo(() => ({
        id: 'project-files',
        scope: 'global' as const,
        entries: desktopCore ? [
            { actionId: 'file.new', run: () => { requestNewProject(); return true; } },
            { actionId: 'file.open', run: () => { askDesktopProjectOrSay('open'); return true; } },
        ] : [],
    }), [desktopCore]));

    const recentItems: MenuItemOrSeparator[] = others.length
        ? others.map(({ id, name, open }) => ({ id: `recent-${id}`, label: name, onClick: open }))
        : [{ id: 'no-recent', label: '(No recent projects)', disabled: true, onClick: () => {} }];
    // Close is offered while the app serves anything but the default project.
    const desktopCanClose = desktopCore && !!servedPatch && !!desktopList && servedPatch !== desktopList.default;

    const exportItems: MenuItemOrSeparator[] = [
        {
            id: 'export-song',
            label: 'Export Song...',
            shortcut: shortcutFor('file.export'),
            disabled: !hasSong,
            onClick: () => window.dispatchEvent(new CustomEvent('openjammer:export-song')),
        },
        {
            id: 'save-copy',
            label: 'Save a Copy...',
            onClick: handleExportCore,
        },
    ];

    const exampleItems: MenuItemOrSeparator[] = examples.length ? [{
        id: 'new-from-example',
        label: 'New from Example',
        submenu: examples.map(({ id, name, open }) => ({ id: `example-${id}`, label: name, onClick: open })),
    }] : [];

    /** Samples the patch or its song plays whose files are not here. */
    const missingItems = missingSamples > 0 ? [{
        id: 'relink-samples',
        label: `Find Missing Samples (${missingSamples})...`,
        onClick: () => useCoreRelink.getState().show(),
    }] : [];

    // Menu definitions
    const fileMenuItems: MenuItemOrSeparator[] = webCore ? [
        // The engine in the page: no folders and no Save; every edit is kept as it is made.
        ...(webActions ? [
            {
                id: 'new-project',
                label: 'New Project',
                onClick: handleNewProject,
            },
            ...exampleItems,
            { type: 'separator' as const },
            {
                id: 'recent-projects',
                label: 'Recent Projects',
                submenu: recentItems,
            },
            ...(webOldSong ? [{
                id: 'import-old-song',
                label: 'Import Old Song',
                onClick: () => { void webActions.importOld().catch((err: unknown) => console.warn('[core] the old song was not brought in:', err)); },
            }] : []),
            { type: 'separator' as const },
        ] as MenuItemOrSeparator[] : []),
        ...exportItems,
        ...missingItems,
    ] : [
        // Desktop on the core: the app serves a project folder.
        ...(desktopCore ? [
            {
                id: 'new-project',
                label: 'New Project',
                shortcut: shortcutFor('file.new'),
                onClick: handleNewProject,
            },
            ...exampleItems,
            {
                id: 'open-project',
                label: 'Open Project Folder...',
                shortcut: shortcutFor('file.open'),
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
                submenu: recentItems,
            },
            ...(desktopOldSong ? [{
                id: 'import-old-song',
                label: 'Import Old Song',
                onClick: handleImportDesktopOldSong,
            }] : []),
            { type: 'separator' as const },
        ] as MenuItemOrSeparator[] : []),
        // File-based workflow (project-less): new canvas, import/export workflow JSON
        {
            id: 'new',
            label: 'New Canvas',
            onClick: newCanvas,
        },
        {
            id: 'import',
            label: 'Import Workflow...',
            onClick: handleImport,
        },
        ...exportItems,
        ...missingItems,
    ];

    const editMenuItems: MenuItemOrSeparator[] = [
        {
            id: 'undo',
            label: 'Undo',
            shortcut: shortcutFor('edit.undo'),
            disabled: !canUndo,
            onClick: () => useGraphStore.getState().undo(),
        },
        {
            id: 'redo',
            label: 'Redo',
            shortcut: shortcutFor('edit.redo'),
            disabled: !canRedo,
            onClick: () => useGraphStore.getState().redo(),
        },
        {
            id: 'steps',
            label: 'History',
            shortcut: shortcutFor('panel.steps'),
            disabled: !hasSteps,
            onClick: () => useSteps.getState().show(),
        },
        { type: 'separator' },
        {
            id: 'delete',
            label: 'Delete Selected',
            shortcut: shortcutFor('edit.delete') ?? 'Del',
            disabled: !hasChosen,
            onClick: deleteSelected,
        },
    ];

    // Help panel toggle
    const handleToggleHelp = useCallback(() => {
        window.dispatchEvent(new CustomEvent('openjammer:toggle-help'));
    }, []);

    const viewMenuItems: MenuItemOrSeparator[] = [
        // The sounds of the project, beside the canvas.
        {
            id: 'core-library',
            label: 'Library',
            shortcut: shortcutFor('panel.library'),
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
            label: 'Show Everything',
            shortcut: shortcutFor('view.resetView'),
            onClick: showAll,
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
        <div className="oj-topbar__menus">
            <DropdownMenu label="File" items={fileMenuItems} />
            <DropdownMenu label="Edit" items={editMenuItems} />
            <DropdownMenu label="View" items={viewMenuItems} />

            {/* What an import of an old project brought, and what it could not. */}
            {importReportName !== null && (
                <LazyDialog dialog={importReportDialog} title={`Imported ${importReportName}`} onClose={closeImportReport} />
            )}
            {relinkOpen && (
                <LazyDialog dialog={coreRelinkDialog} title="Missing samples" onClose={closeRelink} />
            )}
            {sideOpen && (
                <LazyDialog dialog={sideSplit} title="Split into songs" onClose={closeSide} />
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
