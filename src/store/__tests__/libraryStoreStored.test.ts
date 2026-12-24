/**
 * What the old app stored of its library stays stored: its folders, and a row
 * for each file with the key of the file's handle. An old project names a
 * sample by such a row, so the import needs them (`core/coreImport.ts`).
 */
import { expect, it, vi } from 'vitest';

const idb = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn() }));
vi.mock('idb-keyval', () => idb);

const KEY = 'openjammer-library';
const row = (id: string, more: object) => ({
    id, libraryId: 'folder', fileName: `${id}.wav`, relativePath: `${id}.wav`, duration: 1, sampleRate: 48000, channels: 1,
    format: 'wav', hasWaveform: true, tags: ['drums'], favorite: false, addedAt: 1, fileSize: 4, lastModified: 1, status: 'available', ...more,
});
const OLD = {
    libraries: { folder: { id: 'folder', name: 'Songs (Library)', handleKey: 'library-folder', itemCount: 2, status: 'ready' } },
    items: {
        kick: row('kick', { handleKey: 'openjammer-sample-handle-kick' }),
        crop: row('crop', { isVirtual: true, parentItemId: 'kick', cropStartFrame: 10, cropEndFrame: 20, originalDuration: 1 }),
    },
};

it('keeps the old rows and folders through a write, and finds an old sample by its row', async () => {
    localStorage.setItem(KEY, JSON.stringify({ state: OLD, version: 0 }));
    const file = new File(['RIFF'], 'kick.wav');
    idb.get.mockImplementation(async (key: string) => (key === 'openjammer-sample-handle-kick' ? { queryPermission: async () => 'granted', getFile: async () => file } : undefined));
    const { getItemFile, useLibraryStore } = await import('../libraryStore');

    useLibraryStore.getState().trashItem('crop');
    const { libraries, items } = OLD;
    expect(JSON.parse(localStorage.getItem(KEY)!).state).toEqual({ libraries, searches: [], items: { ...items, crop: { ...items.crop, tags: ['drums', 'trash'] } } });

    expect(await getItemFile('kick')).toBe(file);
    expect(await getItemFile('crop')).toBeNull();
    expect(idb.set).not.toHaveBeenCalled();
    expect(idb.del).not.toHaveBeenCalled();
});
