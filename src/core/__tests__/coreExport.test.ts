/**
 * Export Patch Folder in a browser: which stored bytes a patch names, and the
 * folder written through the File System Access shape.
 */

import { describe, expect, it } from 'vitest';
import { blobHashes, freeFolderName, writeProjectFolder } from '../coreExport';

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
});
