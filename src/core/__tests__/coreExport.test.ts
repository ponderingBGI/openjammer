/**
 * Export Patch Folder in a browser: which stored bytes a patch names, and the
 * folder written through the File System Access shape.
 */

import { describe, expect, it } from 'vitest';
import { blobHashes, collectProject, freeFolderName, writeProjectFolder } from '../coreExport';
import type { CoreAnswer, CoreSession } from '../CoreSession';
import type { Kind } from '../protocol';
import { oneAtATime } from '../oneAtATime';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('exporting a patch folder', () => {
    it('names each stored byte a patch uses once', () => {
        expect(blobHashes([`node s audio.sampler zone1=blob:${A}:kick.wav zone2=blob:${B}:snare.wav`, `node t audio.sample sample=blob:${A}:kick.wav`, 'node out audio.out'])).toEqual([A, B]);
    });

    it('writes the files into a new folder, the blobs in theirs', async () => {
        const written = new Map<string, string>();
        const dir = (path: string): Parameters<typeof writeProjectFolder>[0] => ({
            getDirectoryHandle: async (name) => dir(`${path}${name}/`),
            getFileHandle: async (name) => ({
                createWritable: async () => ({
                    write: async (data: Uint8Array) => void written.set(`${path}${name}`, new TextDecoder().decode(data)),
                    close: async () => {},
                }),
            }),
        });
        await writeProjectFolder(dir(''), 'p', {
            files: [
                { path: 'p.oj', bytes: new TextEncoder().encode('node out audio.out\n') },
                { path: `p.oj.blobs/${A}`, bytes: new TextEncoder().encode('RIFF') },
            ],
            missing: [],
        });
        expect([...written]).toEqual([['p/p.oj', 'node out audio.out\n'], [`p/p.oj.blobs/${A}`, 'RIFF']]);
    });

    it('never writes over an earlier export: the next free name', async () => {
        const there = new Set(['p', 'p 2']);
        const files = new Set(['p 3']);
        const parent = {
            getDirectoryHandle: async (name: string) => {
                if (there.has(name)) return parent;
                throw Object.assign(new Error(name), { name: files.has(name) ? 'TypeMismatchError' : 'NotFoundError' });
            },
            getFileHandle: async () => { throw new Error('unused'); },
        } as Parameters<typeof freeFolderName>[0];
        expect(await freeFolderName(parent, 'p')).toBe('p 4');
        expect(await freeFolderName(parent, 'q')).toBe('q');
    });

    it('does not start a second export while one is going', async () => {
        let runs = 0;
        let finish: () => void = () => undefined;
        const once = oneAtATime(async () => {
            runs += 1;
            await new Promise<void>((resolve) => { finish = resolve; });
        });
        const first = once();
        expect(await once()).toBe(false);
        finish();
        expect(await first).toBe(true);
        expect(runs).toBe(1);
        // And a failed one does not block the next.
        const failing = oneAtATime(async () => { throw new Error('no'); });
        await expect(failing()).rejects.toThrow('no');
        await expect(failing()).rejects.toThrow('no');
    });
});

/** An answer as the session hands it over, from the lines the engine said. */
const answer = (ok: boolean, lines: string[] = []): CoreAnswer => ({
    ok,
    lines: lines.map((line) => ({ head: line.slice(0, line.indexOf(' ')), rest: line.slice(line.indexOf(' ') + 1) })),
    reasons: ok ? [] : ['the connection went away'],
});

const feeding = (lead: string): Kind => ({ id: 'group.1', dir: '/p/kinds/group.1', patch: true, in: [], out: [{ name: 'feed', flow: 'stream', type: 'audio', inside: [lead] }] });

/** Kinds of the nodes inside: a saw with a sound out, an LFO with only a number out. */
const BUILT_IN: Kind[] = [
    { id: 'audio.saw', dir: null, in: [], out: [{ name: 'audio', flow: 'stream', type: 'audio' }] },
    { id: 'audio.out', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }], out: [] },
    { id: 'ctl.lfo', dir: null, in: [], out: [{ name: 'value', flow: 'value', type: 'number' }] },
];

/**
 * A session of a patch with one group, whose answers a test makes: `kinds`
 * (what the session read last) and `engine` (what a `kinds` request answers
 * now), the same until a test changes one.
 */
function served(say: (line: string, session: { kinds: Map<string, Kind>; engine: Map<string, Kind> }) => CoreAnswer) {
    const kinds = new Map<string, Kind>([['group.1', feeding('a.audio')], ...BUILT_IN.map((kind) => [kind.id, kind] as const)]);
    const session = {
        kinds,
        engine: new Map(kinds),
        request: async (line: string) => (line === 'kinds' ? answer(true, [...session.engine.values()].map((kind) => `kind ${JSON.stringify(kind)}`)) : say(line, session)),
    };
    return session as unknown as CoreSession & { kinds: Map<string, Kind>; engine: Map<string, Kind> };
}

const root = (line: string): CoreAnswer | undefined =>
    line === 'patch' ? answer(true, ['is node g group.1', 'is node out audio.out', 'is wire g.feed -> out.audio']) : line === 'layout' || line === 'song' ? answer(true) : undefined;

describe('exporting the groups a patch uses', () => {
    it('fails when a group cannot be read, rather than leaving it out', async () => {
        const session = served((line) => root(line) ?? (line === 'inside group.1 layout' ? answer(true) : answer(false)));
        await expect(collectProject(session, 'p')).rejects.toThrow(/group\.1/);
    });

    it('fails when a group\'s places cannot be read, rather than leaving them out', async () => {
        const session = served((line) => root(line) ?? (line === 'inside group.1' ? answer(true, ['is node a audio.saw']) : answer(false)));
        await expect(collectProject(session, 'p')).rejects.toThrow(/group\.1/);
    });

    it('writes a group\'s ports and its patch from one version of it', async () => {
        let asked = 0;
        // Between the snapshot and the answer, another client led the port to `b` and took `a` away.
        const session = served((line, s) => {
            const top = root(line);
            if (top) return top;
            if (line === 'inside group.1 layout') return answer(true);
            asked++;
            s.engine.set('group.1', feeding('b.audio'));
            return answer(true, ['is node b audio.saw']);
        });
        const project = await collectProject(session, 'p');
        const file = (path: string) => new TextDecoder().decode(project.files.find((f) => f.path === path)!.bytes);
        expect(file('kinds/group.1/kind.oj')).toContain('<- b.audio');
        expect(file('kinds/group.1/patch.oj')).toBe('node b audio.saw\n');
        expect(asked).toBeGreaterThanOrEqual(2);
    });

    it('reads the ports from the engine with the patch, not from what the session read last', async () => {
        // Another client led the port to `b` and made `a` an LFO, which has no
        // sound out; the session hears of it only after the export read the group.
        const session = served((line, s) => {
            s.engine.set('group.1', feeding('b.audio'));
            return root(line) ?? (line === 'inside group.1 layout' ? answer(true) : answer(true, ['is node a ctl.lfo', 'is node b audio.saw']));
        });
        const project = await collectProject(session, 'p');
        const file = (path: string) => new TextDecoder().decode(project.files.find((f) => f.path === path)!.bytes);
        expect(file('kinds/group.1/kind.oj')).toContain('<- b.audio');
        expect(file('kinds/group.1/kind.oj')).not.toContain('a.audio');
    });

    it('fails when a group\'s ports lead to a port its node does not have', async () => {
        const session = served((line) => root(line) ?? (line === 'inside group.1 layout' ? answer(true) : answer(true, ['is node a ctl.lfo'])));
        await expect(collectProject(session, 'p')).rejects.toThrow(/a\.audio/);
    });

    it('fails when a group\'s ports and its patch never agree', async () => {
        const session = served((line) => root(line) ?? (line === 'inside group.1 layout' ? answer(true) : answer(true, ['is node b audio.saw'])));
        await expect(collectProject(session, 'p')).rejects.toThrow(/a\.audio/);
    });
});
