/**
 * Groups against a real engine: `oj serve <copy of wobble.oj> --ws`, the
 * graph store attached, nodes grouped, gone into, edited inside and taken
 * back, all through the store's own actions. Every assertion about the
 * project reads the FILES on disk: the patch, its layout, and the kind the
 * group made in the kinds folder beside the patch.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe } from 'vitest';
import { useHistoryStore } from '../../store/historyStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { NodeSocket } from './nodeSocket';
import { CORE, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';
import { groupsFlow, nestedGroupsFlow, until, wait, type GroupsHome } from './groupsFlow';

const SKIP = skipWithoutOj();

/** A served copy of wobble.oj with the graph store attached, started before and stopped after a describe. */
function served(): GroupsHome {
    const at = { dir: '', patchFile: '', engine: null as ChildProcess | null, session: null as unknown as CoreSession, binding: null as unknown as CoreGraphBinding };
    const notices: CoreNotice[] = [];
    const read = (file: string): CoreDoc => (existsSync(file) ? docFromLines(readFileSync(file, 'utf8').split('\n')) : docFromLines([]));
    const kindFile = (kind: string, name: string) => join(at.dir, 'kinds', kind, name);
    const settle = async () => {
        await at.binding.idle();
        // An `inside` or `kinds changed` read may follow the answer.
        await wait(150);
        await at.binding.idle();
    };

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        at.dir = mkdtempSync(join(tmpdir(), 'oj-groups-'));
        at.patchFile = join(at.dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), at.patchFile);
        at.engine = spawn(OJ!, ['serve', at.patchFile, '--ws', '127.0.0.1:0'], { cwd: at.dir, stdio: ['ignore', 'pipe', 'pipe'] });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${at.patchFile}.ws`) ? readFileSync(`${at.patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        at.session = new CoreSession({ url, word, socket: (to) => new NodeSocket(to), reconnect: false });
        at.binding = attachCoreGraph(at.session);
        at.binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        await at.session.connect();
        await settle();
    }, 90_000);

    afterAll(async () => {
        if (at.session?.status === 'live') await at.session.request('stop');
        at.session?.close();
        at.binding?.detach();
        at.engine?.kill();
        _resetCoreModeForTests(undefined);
        if (at.dir) rmSync(at.dir, { recursive: true, force: true });
    });

    return {
        at,
        notices,
        settle,
        patch: () => read(at.patchFile),
        layout: () => read(`${at.patchFile}.layout`),
        manifest: (kind: string) => (existsSync(kindFile(kind, 'kind.oj')) ? readFileSync(kindFile(kind, 'kind.oj'), 'utf8') : ''),
        inner: (kind: string) => read(kindFile(kind, 'patch.oj')),
        places: (kind: string) => read(kindFile(kind, 'patch.oj.layout')),
    };
}

describe.skipIf(SKIP)('groups on a served patch', () => groupsFlow(served()));

describe.skipIf(SKIP)('leads of groups, and groups inside groups', () => nestedGroupsFlow(served()));
