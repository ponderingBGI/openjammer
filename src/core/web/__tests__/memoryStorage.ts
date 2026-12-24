/**
 * A project storage in memory, for the tests of the page's projects: every
 * project's files, and a way to make an append fail.
 */

import { cleanName, newProjectId, type NoteName, type ProjectMeta, type ProjectStorage } from '../webStorage';

export function memory() {
    const metas = new Map<string, ProjectMeta>();
    const logs = new Map<string, string>();
    const steps = new Map<string, string>();
    const versions = new Map<string, string>();
    const notes = new Map<string, string>();
    const blobs = new Map<string, Map<string, Uint8Array>>();
    let fail: ((text: string) => string | null) | null = null;
    let clock = 1000;
    const blobsOf = (id: string) => {
        let found = blobs.get(id);
        if (!found) blobs.set(id, (found = new Map()));
        return found;
    };
    const storage: ProjectStorage = {
        list: async () => [...metas.values()].filter((meta) => !meta.thrown).sort((a, b) => b.opened - a.opened),
        thrown: async () => [...metas.values()].filter((meta) => meta.thrown).sort((a, b) => b.thrown! - a.thrown!),
        async throwAway(id, away = true) {
            const { thrown: _, ...meta } = metas.get(id)!;
            metas.set(id, away ? { ...meta, thrown: ++clock } : meta);
        },
        async erase(id) {
            metas.delete(id);
            logs.delete(id);
        },
        async create(name, fill) {
            const id = newProjectId();
            logs.set(id, '');
            await fill?.(id);
            const meta = { id, name: cleanName(name), created: ++clock, opened: clock };
            metas.set(meta.id, meta);
            return meta;
        },
        async touch(meta) {
            const touched = { ...meta, opened: ++clock };
            metas.set(meta.id, touched);
            return touched;
        },
        read: async (id) => logs.get(id) ?? '',
        async append(id, text) {
            const why = fail?.(text);
            if (why) throw new Error(why);
            logs.set(id, (logs.get(id) ?? '') + text);
        },
        async rewrite(id, text) {
            logs.set(id, text);
        },
        async rename(meta, name) {
            const renamed: ProjectMeta = { ...meta, name: cleanName(name), named: true };
            metas.set(meta.id, renamed);
            return renamed;
        },
        readSteps: async (id) => steps.get(id) ?? '',
        async appendSteps(id, text) {
            steps.set(id, (steps.get(id) ?? '') + text);
        },
        readVersions: async (id) => versions.get(id) ?? '',
        readNote: async (id, name: NoteName) => notes.get(`${id}/${name}`) ?? '',
        async writeNote(id, name, text) {
            notes.set(`${id}/${name}`, text);
        },
        listBlobs: async (id) => new Map([...blobsOf(id)].map(([hash, bytes]) => [hash, bytes.length])),
        readBlob: async (id, hash) => blobsOf(id).get(hash)?.slice() ?? null,
        async writeBlob(id, hash, bytes) {
            blobsOf(id).set(hash, bytes.slice());
        },
        async tidyBlobs() {},
        async deleteBlob(id, hash) {
            blobsOf(id).delete(hash);
        },
    };
    return { storage, logs, steps, versions, notes, metas, blobsOf, failWith: (f: typeof fail) => (fail = f) };
}
