/**
 * The page's own project in the top bar (`?core=web` only): its name, which
 * a click renames in place; a pill only when something is wrong (no engine,
 * not saved, read only) or a new version waits, with the reason in its hint; and the versions, behind
 * one button.
 *
 * Saving is never shown: every edit is written as it is taken, and the
 * versions are taken by themselves. Words are kept to one or two on a
 * control; anything longer is a hint (`src/hints.ts`).
 */

import { useEffect, useRef, useState } from 'react';
import { Button, Chip, Hint, IconButton, Input, List, ListRow, StatusPill, Surface } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { OTHER_BUILD } from '../../core/web/webAssets';
import { useWebProject } from '../../core/web/webProjectStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { registerAll, type Action } from '../../store/commandRegistry';
import { versionLabel, versionTime } from '../../core/web/versionWords';
import './WebProjectBar.css';

const VersionsGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M2.2 8a5.8 5.8 0 1 0 1.7-4.1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M1.8 1.9v2.6h2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8 4.8V8l2.2 1.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const byName = (title: string, aka: string[], run: () => void): Action => ({ id: `app.project.${title.toLowerCase().replace(' ', '-')}`, title, group: 'Projects', aka, targets: ['global'], surfaces: ['palette'], run });

function ProjectName() {
    const name = useWebProject((s) => s.name);
    const actions = useWebProject((s) => s.actions);
    // Open in another tab: that tab names it, so here the name is only shown.
    const readOnly = useWebProject((s) => s.save === 'readonly');
    const [editing, setEditing] = useState<string | null>(null);
    const renames = Boolean(name && actions && !readOnly);
    useEffect(() => (renames ? registerAll([byName('Rename project', ['name project', 'name this song'], () => setEditing(useWebProject.getState().name))]) : undefined), [renames]);
    if (!name) return null;
    if (editing !== null) {
        const done = (keep: boolean) => {
            if (keep && editing.trim() && editing !== name) void actions?.rename(editing).catch((error: unknown) => console.warn('[core] the project was not renamed:', error));
            setEditing(null);
        };
        return (
            <form className="oj-web-project__rename" onSubmit={(event) => { event.preventDefault(); done(true); }}>
                <Input
                    aria-label="Project name"
                    autoFocus
                    value={editing}
                    maxLength={80}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => setEditing(event.target.value)}
                    onBlur={() => done(true)}
                    onKeyDown={(event) => { if (event.key === 'Escape') done(false); }}
                />
            </form>
        );
    }
    if (!actions || readOnly) return <Chip className="oj-topbar__project oj-topbar__near" hint={HINTS.project}>{name}</Chip>;
    return (
        <Hint {...HINTS.pageRename}>
            <button type="button" className="oj-web-project__name oj-topbar__near" data-testid="web-project-name" onClick={() => setEditing(name)}>
                <Chip className="oj-topbar__project">{name}</Chip>
            </button>
        </Hint>
    );
}

function Versions() {
    const versions = useWebProject((s) => s.versions);
    const actions = useWebProject((s) => s.actions);
    const readOnly = useWebProject((s) => s.save === 'readonly');
    // A take still being made would land in the version put back: Back waits for the stop.
    const recording = useArrangementStore((s) => s.isRecording);
    const [open, setOpen] = useState(false);
    const [chosen, setChosen] = useState<string | null>(null);
    const [naming, setNaming] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const wrapRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!open) return undefined;
        // Opened by its name, the keys go on in the list.
        wrapRef.current?.querySelector<HTMLElement>('[data-testid="web-version"]')?.focus();
        const away = (event: PointerEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('pointerdown', away);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', away);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    const some = actions !== null && versions.length > 0;
    useEffect(() => (some ? registerAll([byName('Versions', ['history', 'go back', 'earlier version', 'restore', 'backup'], () => setOpen(true))]) : undefined), [some]);
    if (!actions || !some) return null;

    const back = (id: string) => {
        setBusy(true);
        actions
            .back(id)
            .catch((error: unknown) => console.warn('[core] could not go back to that version:', error))
            .finally(() => {
                setBusy(false);
                setChosen(null);
            });
    };
    // A name begun for one version is never shown or given for another.
    const choose = (id: string | null) => {
        setChosen(id);
        setNaming(null);
    };
    const name = (id: string, text: string) => {
        void actions.nameVersion(id, text).catch((error: unknown) => console.warn('[core] the version was not named:', error));
        setNaming(null);
    };

    return (
        <div className="oj-web-versions oj-topbar__near" ref={wrapRef}>
            <IconButton label="Versions" hint={HINTS.pageVersions} icon={<VersionsGlyph />} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)} />
            {open && (
                <Surface elevation="overlay" radius="lg" className="oj-web-versions__panel" role="dialog" aria-label="Versions">
                    <List aria-label="Versions" className="oj-web-versions__list">
                        {versions.map((row, index) => {
                            const selected = chosen === row.id;
                            const label = versionLabel(row);
                            return (
                                <Hint key={row.id} hint={new Date(row.time).toLocaleString()} describe={false}><ListRow
                                    selected={selected}
                                    current={index === 0}
                                    tabIndex={0}
                                    data-testid="web-version"
                                    onClick={() => choose(selected ? null : row.id)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' && event.target === event.currentTarget) choose(selected ? null : row.id);
                                    }}
                                >
                                    <span className="oj-web-versions__time">{versionTime(row.time)}</span>
                                    {selected && naming !== null ? (
                                        <form className="oj-web-versions__naming" onSubmit={(event) => { event.preventDefault(); name(row.id, naming); }} onClick={(event) => event.stopPropagation()}>
                                            <Input aria-label="Version name" autoFocus value={naming} maxLength={60} onChange={(event) => setNaming(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setNaming(null); } }} />
                                        </form>
                                    ) : (
                                        <span className="oj-web-versions__what">
                                            {row.name ? <strong>{row.name}</strong> : null}
                                            <span className={row.name ? 'oj-web-versions__summary' : undefined}>{label}</span>
                                        </span>
                                    )}
                                    {/* On a line of their own, so the summary is never cut short by them. */}
                                    {selected && naming === null && (
                                        <span className="oj-web-versions__acts">
                                            {index > 0 && (
                                                <Button variant="primary" disabled={busy || readOnly || recording} hint={readOnly ? HINTS.pageReadOnly : recording ? HINTS.pageRecording : undefined} onClick={(event) => { event.stopPropagation(); back(row.id); }}>
                                                    Go back
                                                </Button>
                                            )}
                                            <Button variant="secondary" disabled={readOnly} onClick={(event) => { event.stopPropagation(); setNaming(row.name ?? ''); }}>
                                                Name
                                            </Button>
                                        </span>
                                    )}
                                </ListRow></Hint>
                            );
                        })}
                    </List>
                </Surface>
            )}
        </div>
    );
}

/** The engine in the page did not start: two words; why is said in the console, for whoever runs the site. */
function EnginePill() {
    const status = useCoreRuntime((s) => s.status);
    const detail = useCoreRuntime((s) => s.detail);
    if (status !== 'closed' && status !== 'refused') return null;
    // A page whose engine is of a newer deploy: a reload brings both of the same build.
    if (detail === OTHER_BUILD) {
        return (
            <Hint {...HINTS.pageReload}>
                <button type="button" className="oj-web-project__name oj-web-project__old" data-testid="web-engine-reload" onClick={() => window.location.reload()}>
                    <StatusPill status="warn">Reload</StatusPill>
                </button>
            </Hint>
        );
    }
    return (
        <StatusPill status="bad" hint={HINTS.pageNoEngine} data-testid="web-engine-pill">
            No engine
        </StatusPill>
    );
}

/** A new version, for a page that plays: taken when the person says so (`PwaUpdatePrompt`). */
function UpdatePill() {
    const update = useWebProject((s) => s.update);
    if (!update) return null;
    return (
        <Hint {...HINTS.pageUpdate}>
            <button type="button" className="oj-web-project__name oj-web-project__old" data-testid="web-update" onClick={update}>
                <StatusPill status="info">Update</StatusPill>
            </button>
        </Hint>
    );
}

function SavePill() {
    const save = useWebProject((s) => s.save);
    const why = useWebProject((s) => s.why);
    if (save === 'unsaved') {
        return (
            <StatusPill status="warn" hint={why ? { ...HINTS.pageNotSaved, explain: `Not saved: ${why}` } : HINTS.pageNotSaved} data-testid="web-save-pill">
                Not saved
            </StatusPill>
        );
    }
    if (save === 'readonly') {
        return (
            <StatusPill status="warn" hint={HINTS.pageReadOnly} data-testid="web-save-pill">
                Read only
            </StatusPill>
        );
    }
    return null;
}

/** The song this browser kept before the core: offered until it is brought in. */
function OldSong() {
    const waiting = useWebProject((s) => s.oldSong);
    const actions = useWebProject((s) => s.actions);
    const [busy, setBusy] = useState(false);
    if (!waiting || !actions) return null;
    const bring = () => {
        setBusy(true);
        actions.importOld().catch((error: unknown) => {
            console.warn('[core] the old song was not brought in:', error);
            setBusy(false);
        });
    };
    return (
        <Hint {...HINTS.pageOldSong}>
            <button
                type="button"
                className="oj-web-project__name oj-web-project__old"
                data-testid="web-old-song"
                disabled={busy}
                onClick={bring}
            >
                <Chip>Old song</Chip>
            </button>
        </Hint>
    );
}

export function WebProjectBar() {
    if (!inWebCore()) return null;
    return (
        <span className="oj-web-project">
            <EnginePill />
            <UpdatePill />
            <SavePill />
            <OldSong />
            <ProjectName />
            <Versions />
        </span>
    );
}
