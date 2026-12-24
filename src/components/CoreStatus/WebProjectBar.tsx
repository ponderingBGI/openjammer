/**
 * The page's own project in the top bar (`?core=web` only): its name, which
 * a click renames in place; a pill only when something is wrong (no engine,
 * not saved, read only) or a new version waits, with the reason in its hint.
 *
 * Saving is never shown: every edit is written as it is taken. Words are kept to one or two on a
 * control; anything longer is a hint (`src/hints.ts`).
 */

import { useEffect, useState } from 'react';
import { Chip, Hint, Input, StatusPill } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { OTHER_BUILD } from '../../core/web/webAssets';
import { useWebProject } from '../../core/web/webProjectStore';
import { registerAll, type Action } from '../../store/commandRegistry';
import './WebProjectBar.css';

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
        </span>
    );
}
