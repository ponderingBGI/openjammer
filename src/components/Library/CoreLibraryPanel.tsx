/**
 * CoreLibraryPanel — the library card, on the core: the samples the served
 * project keeps, as the engine lists them (`blobs`), with the tags, pins,
 * names and trash the person gives them kept in `libraryStore` as before
 * (`core/coreLibrary.ts`).
 *
 * It is the same card as `LibraryNode` (NodeShell, the tag rail and the file
 * list, its CSS and its one undo step per gesture through
 * `recordLibraryEdit`), floating over the canvas rather than placed on it:
 * the library is the project's, not a node of the patch, so it is opened from
 * the View menu or by adding a Library node, and closed with its ×.
 *
 * - A row is dragged onto the canvas (an `audio.sample` that plays it) or onto
 *   a sample's face; "Load on chosen" sets the first sample input of the one
 *   chosen node to it. Both are one step of undo.
 * - "Add files…" and "Add folder…", or files dropped on the card, keep sounds
 *   beside the patch (`keep`), written as a WAV when the kinds cannot read
 *   them as they are.
 * - A blob whose bytes are not here is struck through and counted in a
 *   banner whose button opens the relink sheet (`CoreRelinkDialog`).
 * - The trash only hides a row: what is beside the patch stays until
 *   `oj blob gc` collects what nothing names.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Button, Callout, Chip, IconButton, IconClose, Input, List, ListRow, NodeShell, WaveformView } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { useLibraryStore, getTagColor } from '../../store/libraryStore';
import { recordLibraryEdit } from '../../store/libraryVerbs';
import { useGraphStore } from '../../store/graphStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import type { StoredBlob } from '../../core/coreLive';
import { peaksOf, type Shape } from '../../core/coreSamples';
import {
    addedShape,
    addToLibrary,
    constantOf,
    libraryRows,
    loadOnNode,
    renameCoreItem,
    sampleInputOf,
    syncCoreLibrary,
    type CoreLibraryRow,
} from '../../core/coreLibrary';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { ScrollContainer } from '../common/ScrollContainer';
import { formatSampleDuration } from '../../utils/audioMetadata';
import '../Nodes/LibraryNode.css';
import './CoreLibraryPanel.css';

const AUDIO = 'audio/*,.wav,.mp3,.ogg,.flac,.aiff,.aif,.m4a';

function sizeLabel(bytes: number): string {
    if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
    if (bytes >= 1 << 10) return `${Math.round(bytes / (1 << 10))} KB`;
    return `${bytes} B`;
}

/** The core library, when the panel is open. */
export function CoreLibraryHost() {
    const open = useCoreLibraryPanel((state) => state.open);
    return open ? <CoreLibraryPanel /> : null;
}

export function CoreLibraryPanel() {
    const binding = useCoreRuntime((state) => state.binding);
    const status = useCoreRuntime((state) => state.status);
    const items = useLibraryStore((state) => state.items);
    const pinnedTags = useLibraryStore((state) => state.pinnedTags);
    const chosen = useGraphStore((state) => (state.selectedNodeIds.size === 1 ? [...state.selectedNodeIds][0]! : null));
    const [list, setList] = useState<StoredBlob[]>([]);
    const [query, setQuery] = useState('');
    const [tag, setTag] = useState<string | null>(null);
    const [current, setCurrent] = useState<string | null>(null);
    const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
    const [newTag, setNewTag] = useState<string | null>(null);
    const [dropTag, setDropTag] = useState<string | null>(null);
    const [adding, setAdding] = useState<string | null>(null);
    const [over, setOver] = useState(false);
    const [shape, setShape] = useState<{ hash: string; shape: Shape } | null>(null);
    const filesRef = useRef<HTMLInputElement>(null);
    const folderRef = useRef<HTMLInputElement>(null);

    // The engine's list, read again whenever the patch or what is beside it changes.
    const refresh = useCallback(async () => {
        if (!binding) return;
        const blobs = await binding.session.blobs();
        if (!blobs) return;
        syncCoreLibrary(blobs);
        setList(blobs);
    }, [binding]);

    // What the relink sheet or a load supplied changes the engine's missing list: read the library again then too.
    const missingNow = useCoreLive((state) => state.missing);
    useEffect(() => {
        if (!binding || status !== 'live') return undefined;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const soon = (ms = 150) => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => void refresh(), ms);
        };
        soon(0);
        const session = binding.session;
        const later = () => soon();
        const offs = [session.on('op', later), session.on('kept', later), session.on('missing', later), session.on('reloaded', later), session.on('recorded', later), session.on('song', later), session.on('songReloaded', later)];
        return () => {
            if (timer) clearTimeout(timer);
            for (const off of offs) off();
        };
    }, [binding, status, refresh, missingNow]);

    const rows = useMemo(() => libraryRows(list, items, query, tag), [list, items, query, tag]);
    const missing = useMemo(() => list.filter((blob) => blob.where === 'missing').length, [list]);
    // Every tag the person has (the same tags as the old card's), pinned ones above.
    const allTags = useLibraryStore((state) => state.allTags);
    const tags = useMemo(() => allTags.filter((t) => t !== 'trash' && !pinnedTags.includes(t)), [allTags, pinnedTags]);
    const currentRow = rows.find((row) => row.item.id === current) ?? null;
    const chosenPort = binding && chosen ? sampleInputOf(binding, chosen) : null;

    // The shape of the chosen row: what was added here, or what the engine holds of a named blob.
    const hash = currentRow && currentRow.blob.where !== 'missing' ? currentRow.blob.hash : null;
    const added = hash ? addedShape(hash) : undefined;
    const named = Boolean(currentRow?.blob.readers.length);
    useEffect(() => {
        if (!binding || !hash || added || !named) return undefined;
        let alive = true;
        void peaksOf(binding.session, hash).then((found) => {
            if (alive && found) setShape({ hash, shape: found });
        });
        return () => {
            alive = false;
        };
    }, [binding, hash, added, named]);

    const add = async (files: readonly File[]) => {
        if (!binding || !files.length) return;
        let results: Awaited<ReturnType<typeof addToLibrary>>;
        try {
            results = await addToLibrary(binding.session, files, setAdding);
        } finally {
            setAdding(null);
        }
        await refresh();
        const kept = results.filter((r) => 'hash' in r).length;
        const refused = results.filter((r): r is { file: string; why: string } => 'why' in r);
        if (kept) toast.success(`${kept} sample${kept === 1 ? '' : 's'} added to the library`);
        if (refused.length) toast.warning(`${refused.length} file${refused.length === 1 ? '' : 's'} not added`, { description: refused.slice(0, 4).map((r) => `${r.file}: ${r.why}`).join('\n') });
    };

    const loadOnChosen = async (row: CoreLibraryRow) => {
        if (!binding || !chosen || !chosenPort) return;
        const ok = await loadOnNode(binding, chosen, chosenPort, row);
        if (ok) toast.success(`${row.item.fileName} loaded on ${chosen}`);
    };

    const tagRow = (name: string, pinned: boolean) => <ListRow
        key={name}
        className={`library-tag${dropTag === name ? ' is-drop-target' : ''}`}
        selected={tag === name}
        style={{ '--tag-color': getTagColor(name) } as React.CSSProperties}
        role="option"
        tabIndex={0}
        onClick={() => setTag(tag === name ? null : name)}
        onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            setTag(tag === name ? null : name);
        }}
        onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(BLOB_DRAG_TYPE)) return;
            event.preventDefault();
            setDropTag(name);
        }}
        onDragLeave={() => setDropTag(null)}
        onDrop={(event) => {
            event.preventDefault();
            setDropTag(null);
            const id = event.dataTransfer.getData('application/x-openjammer-library-row');
            if (id && !useLibraryStore.getState().items[id]?.tags.includes(name)) {
                recordLibraryEdit(name === 'trash' ? 'Move sample to trash' : 'Tag sample', () => useLibraryStore.getState().addTagToItem(id, name));
            }
        }}
        title={pinned ? 'Click to filter, drop a sample here to tag it' : 'Click to filter, drop a sample here to tag it, pin it to keep it at hand'}
        actions={<IconButton
            variant="ghost"
            className="library-tag__action"
            label={pinned ? `Unpin ${name}` : `Pin ${name}`}
            onClick={(event) => {
                event.stopPropagation();
                recordLibraryEdit(pinned ? 'Unpin tag' : 'Pin tag', () => (pinned ? useLibraryStore.getState().unpinTag(name) : useLibraryStore.getState().pinTag(name)));
            }}
            icon={pinned ? <IconClose size={12} /> : <span aria-hidden="true">↑</span>}
            title={pinned ? 'Unpin tag' : 'Pin tag'}
        />}
    >
        <span className="library-tag__dot" aria-hidden="true" />
        <span className="library-tag__name">{name}</span>
    </ListRow>;

    const fileRow = (row: CoreLibraryRow) => {
        const { item, blob } = row;
        const trashed = item.tags.includes('trash');
        const isMissing = blob.where === 'missing';
        const isEditing = editing?.id === item.id;
        const shownTags = item.tags.filter((t) => t !== 'trash');
        const classes = ['library-file-row', isMissing && 'is-missing', trashed && 'is-trashed', isEditing && 'is-editing'].filter(Boolean).join(' ');
        const where = blob.where === 'shared' ? 'in the shared folder' : isMissing ? 'missing' : 'beside the patch';
        const readers = blob.readers.length ? `played by ${blob.readers.join(', ')}` : 'nothing plays it yet';
        return <ListRow
            key={item.id}
            data-item-id={item.id}
            data-core-blob={blob.hash}
            className={classes}
            selected={current === item.id}
            role="option"
            tabIndex={0}
            onClick={() => !isEditing && setCurrent(item.id)}
            onKeyDown={(event) => {
                if (isEditing) return;
                if (event.key === 'Enter' || event.key === ' ') {
                    // A button in the row (Load, Restore, a tag's remove) takes its own key.
                    if (event.target !== event.currentTarget) return;
                    event.preventDefault();
                    setCurrent(item.id);
                    return;
                }
                if (event.key !== 'Delete' && event.key !== 'Backspace') return;
                // The row's key, not the canvas's: it must not delete the chosen nodes too.
                event.preventDefault();
                event.stopPropagation();
                if (!trashed) recordLibraryEdit('Move sample to trash', () => useLibraryStore.getState().trashItem(item.id));
            }}
            draggable={!trashed && !isEditing && !isMissing}
            onDragStart={(event: DragEvent) => {
                const constant = constantOf(row);
                event.dataTransfer.setData(BLOB_DRAG_TYPE, constant);
                event.dataTransfer.setData('application/x-openjammer-library-row', item.id);
                event.dataTransfer.setData('text/plain', constant);
                event.dataTransfer.effectAllowed = 'copy';
            }}
            title={`${item.fileName}: ${where}, ${readers}. Drag it onto the canvas or a sample, double-click the name to rename it`}
            actions={<>
                <span className="library-file-row__tags">
                    {shownTags.slice(0, 1).map((t) => <span key={t} className="library-file-row__tagpair">
                        <Chip className="library-file-row__tag" title={`Tagged ${t}`}>{t}</Chip>
                        <IconButton
                            variant="ghost"
                            className="library-file-row__untag"
                            label={`Remove ${t} tag`}
                            onClick={(event) => {
                                event.stopPropagation();
                                recordLibraryEdit('Remove tag', () => useLibraryStore.getState().removeTagFromItem(item.id, t));
                            }}
                            icon={<IconClose size={11} />}
                            title={`Remove ${t} tag`}
                        />
                    </span>)}
                    {shownTags.length > 1 && <Chip className="library-file-row__more" title={`Also tagged ${shownTags.slice(1).join(', ')}`}>+{shownTags.length - 1}</Chip>}
                </span>
                {chosenPort && !trashed && !isMissing && <Button
                    variant="ghost"
                    className="core-library__load"
                    onClick={(event) => {
                        event.stopPropagation();
                        void loadOnChosen(row);
                    }}
                    title={`Set ${chosen}.${chosenPort} to ${item.fileName}`}
                >
                    Load
                </Button>}
                <IconButton
                    variant="ghost"
                    className={`library-file-row__trash${trashed ? ' is-restore' : ''}`}
                    label={trashed ? `Restore ${item.fileName}` : `Move ${item.fileName} to trash`}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (trashed) recordLibraryEdit('Restore sample', () => useLibraryStore.getState().restoreItem(item.id));
                        else recordLibraryEdit('Move sample to trash', () => useLibraryStore.getState().trashItem(item.id));
                    }}
                    icon={trashed ? <span aria-hidden="true">↺</span> : <IconClose size={13} />}
                    title={trashed ? 'Restore' : 'Move to trash (the bytes stay beside the patch)'}
                />
            </>}
        >
            {isEditing ? <Input
                autoFocus
                className="library-file-row__rename"
                value={editing.name}
                onChange={(event) => setEditing({ id: item.id, name: event.target.value })}
                onBlur={() => {
                    recordLibraryEdit('Rename sample', () => renameCoreItem(item.id, editing.name));
                    setEditing(null);
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                    if (event.key === 'Escape') setEditing(null);
                }}
                onClick={(event) => event.stopPropagation()}
                aria-label="Sample name"
            /> : <span
                className="library-file-row__name"
                onDoubleClick={(event) => {
                    event.stopPropagation();
                    setEditing({ id: item.id, name: item.fileName });
                }}
            >
                {blob.where === 'shared' && <span className="core-library__where" title="Its bytes are in the shared folder of every project">shared</span>}
                {item.fileName}
            </span>}
            <span className="oj-node__readout library-file-row__len">
                {item.duration ? formatSampleDuration(item.duration) : isMissing ? '—' : sizeLabel(blob.size)}
            </span>
        </ListRow>;
    };

    const shown = added ?? (hash && shape?.hash === hash ? shape.shape : null);
    const dropFiles = (event: DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(false);
        void add([...event.dataTransfer.files]);
    };

    return <NodeShell
        className={`schematic-node library-node core-library${over ? ' is-drop-target' : ''}`}
        title="Library"
        nodeType={`${list.length} SAMPLES`}
        headerAction={<IconButton variant="ghost" label="Close the library" icon={<IconClose size={13} />} onClick={() => useCoreLibraryPanel.getState().close()} title="Close the library" />}
        onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={dropFiles}
        data-core-library=""
    >
        <div className="library-body" onMouseDown={(event) => event.stopPropagation()}>
            {missing > 0 && <Callout variant="danger" className="library-missing" title={`${missing} sample${missing === 1 ? '' : 's'} the patch plays ${missing === 1 ? 'is' : 'are'} not on this computer`}>
                <p className="library-missing__body">
                    Their rows are struck through. Point OpenJammer at the files and every input that plays them plays again.
                </p>
                <Button className="library-missing__cta" onClick={() => useCoreRelink.getState().show()}>
                    Relink {missing} missing sample{missing === 1 ? '' : 's'}…
                </Button>
            </Callout>}
            <div className="library-panels">
                <div className="library-tags-panel core-library__tags">
                    <div className="library-section-head"><span className="library-section-head__title">Pinned</span></div>
                    <List role="listbox" aria-label="Pinned tags" className="library-tag-list">
                        {pinnedTags.map((t) => tagRow(t, true))}
                    </List>
                    {pinnedTags.length === 0 && <p className="library-hint">Pin a tag to keep it at hand.</p>}
                    <div className="library-section-head">
                        <span className="library-section-head__title">All tags</span>
                        <Button variant="ghost" className="library-add-tag" onClick={() => setNewTag('')} title="Make a new tag">+ New</Button>
                    </div>
                    {newTag !== null && <Input
                        autoFocus
                        className="library-new-tag"
                        value={newTag}
                        placeholder="Tag name..."
                        aria-label="New tag name"
                        onChange={(event) => setNewTag(event.target.value)}
                        onBlur={() => {
                            const name = newTag.trim();
                            if (name) recordLibraryEdit('Create tag', () => useLibraryStore.getState().createTag(name));
                            setNewTag(null);
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                            if (event.key === 'Escape') setNewTag(null);
                        }}
                    />}
                    <ScrollContainer mode="dropdown" className="library-tags-scroll">
                        <List role="listbox" aria-label="All tags" className="library-tag-list">
                            {tags.map((t) => tagRow(t, false))}
                            {tagRow('trash', false)}
                        </List>
                    </ScrollContainer>
                </div>
                <div className="library-files-panel">
                    <div className="library-search">
                        <Input
                            className="library-search__input"
                            type="search"
                            placeholder="Search samples and tags"
                            aria-label="Search samples and tags"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        {tag && <Chip className="library-filter-chip" pressed role="button" tabIndex={0} onClick={() => setTag(null)} title="Clear the tag filter">{tag} x</Chip>}
                    </div>
                    <div className="core-library__actions">
                        <Button variant="secondary" onClick={() => filesRef.current?.click()} disabled={!binding || adding !== null}>Add files…</Button>
                        <Button variant="ghost" onClick={() => folderRef.current?.click()} disabled={!binding || adding !== null}>Add folder…</Button>
                        {adding && <span className="oj-node__readout core-library__adding" role="status">Adding {adding}</span>}
                    </div>
                    {shown && currentRow && <div className="library-feed">
                        <WaveformView
                            className="library-feed__clip"
                            peaks={shown.peaks}
                            durationLabel={shown.seconds ? formatSampleDuration(shown.seconds) : '-'}
                            name={currentRow.item.fileName}
                            selected
                            title={currentRow.blob.readers.length ? `Played by ${currentRow.blob.readers.join(', ')}` : 'Nothing plays it yet'}
                        />
                    </div>}
                    <ScrollContainer mode="dropdown" className="library-files">
                        {rows.length === 0
                            ? <p className="library-hint library-hint--center">
                                {query || tag ? 'Nothing matches that.' : 'No samples yet. Add files, or load one on a sample node.'}
                            </p>
                            : <List role="listbox" aria-label="Samples" className="library-file-list">{rows.map(fileRow)}</List>}
                    </ScrollContainer>
                </div>
            </div>
            <input ref={filesRef} type="file" multiple accept={AUDIO} className="core-library__input" data-core-library-files="" onChange={(event) => {
                void add([...(event.target.files ?? [])]);
                event.target.value = '';
            }} />
            <input
                ref={(element) => {
                    folderRef.current = element;
                    // A folder picker is a non-standard attribute React does not type.
                    element?.setAttribute('webkitdirectory', '');
                }}
                type="file"
                multiple
                className="core-library__input"
                onChange={(event) => {
                    void add([...(event.target.files ?? [])]);
                    event.target.value = '';
                }}
            />
        </div>
    </NodeShell>;
}
