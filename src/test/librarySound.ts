import { useLibraryStore, type LibraryItem } from '../store/libraryStore';
import { recordLibraryEdit } from '../store/libraryVerbs';

/** A sound of the library, with these tags. */
const tagged = (tags: string[]): Record<string, LibraryItem> => ({ kick: { id: 'kick', libraryId: 'core-blobs', fileName: 'kick.wav', relativePath: 'kick.wav', duration: 1, sampleRate: 48_000, channels: 1, format: 'wav', hasWaveform: false, tags, favorite: false, addedAt: 1, fileSize: 4, lastModified: 0, status: 'available' } });

/** The library with one sound in it and nothing said of it. */
export const oneSound = () => useLibraryStore.setState({ items: tagged([]) });

/** Tag that sound, as a person does: one step of undo. */
export const tag = (...tags: string[]) => recordLibraryEdit('Tag', () => useLibraryStore.setState({ items: tagged(tags) }));

export const tags = () => useLibraryStore.getState().items.kick!.tags;
