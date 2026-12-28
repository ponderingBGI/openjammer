/**
 * Library Store - what the person says of the samples the library shows: a
 * name, tags, the trash. The samples themselves are the engine's
 * (`core/coreLibrary.ts`).
 *
 * The old app kept its samples here too: folders it had scanned, and a row for
 * each file with the key of its handle. Nothing adds to those now. They stay
 * stored as they are, because importing an old project finds a sample's bytes
 * through its row (`getItemFile`).
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { get as idbGet } from 'idb-keyval';
import type { SampleMetadata } from '../utils/audioMetadata';
import { verifyPermission } from '../utils/fileSystemAccess';

// ============================================================================
// Types
// ============================================================================

export interface LibraryItem extends SampleMetadata {
  /** Status for this item */
  status: 'available' | 'missing' | 'loading';
  /** On a row of the old app: the key its file's handle is stored under in IndexedDB. */
  handleKey?: string;
  /** On bars kept from a speaker: the bar of the transport they began with, from 0. */
  bar?: number;
}

/** The tag of a sound that was taken off the shelf. */
export const TRASH = 'trash';

// ============================================================================
// Store Interface
// ============================================================================

interface LibraryStore {
  /** The old app's folders: never read, kept so that a write does not take them out of storage. */
  libraries: Record<string, unknown>;
  items: Record<string, LibraryItem>;
  /** The searches of the shelf that are kept, as their words. */
  searches: string[];

  /** Keep a search, or let go of one that is kept. */
  toggleSearch: (words: string) => void;
  updateItem: (itemId: string, updates: Partial<LibraryItem>) => void;
  /** Off the shelf, by a tag nobody sees: the bytes stay with the project. */
  trashItem: (itemId: string) => void;
  restoreItem: (itemId: string) => void;
}

// ============================================================================
// Store Implementation
// ============================================================================

export const useLibraryStore = create<LibraryStore>()(
  persist(
    (set, get) => ({
      // Initial state
      libraries: {},
      items: {},
      searches: [],

      toggleSearch: (words: string) => set(({ searches }) => ({ searches: searches.includes(words) ? searches.filter((one) => one !== words) : [...searches, words] })),

      updateItem: (itemId: string, updates: Partial<LibraryItem>) => {
        set(state => {
          // Validate item exists before updating
          const existingItem = state.items[itemId];
          if (!existingItem) {
            console.warn(`[Library] updateItem: item ${itemId} not found`);
            return state;
          }
          return {
            items: {
              ...state.items,
              [itemId]: { ...existingItem, ...updates },
            },
          };
        });
      },

      trashItem: (itemId: string) => {
        const tags = get().items[itemId]?.tags;
        if (tags && !tags.includes(TRASH)) get().updateItem(itemId, { tags: [...tags, TRASH] });
      },

      restoreItem: (itemId: string) => {
        const tags = get().items[itemId]?.tags;
        if (tags?.includes(TRASH)) get().updateItem(itemId, { tags: tags.filter((tag) => tag !== TRASH) });
      },
    }),
    {
      name: 'openjammer-library',
      // Custom storage with error handling for quota exceeded (I8)
      storage: {
        getItem: (name: string) => {
          if (typeof localStorage === 'undefined') return null;
          try {
            const value = localStorage.getItem(name);
            return value ? JSON.parse(value) : null;
          } catch (e) {
            console.error('[Library] Storage read failed:', e);
            return null;
          }
        },
        setItem: (name: string, value: unknown) => {
          if (typeof localStorage === 'undefined') return;
          try {
            localStorage.setItem(name, JSON.stringify(value));
          } catch (e) {
            if (e instanceof DOMException && e.name === 'QuotaExceededError') {
              console.error('[Library] Storage quota exceeded - library data may not persist');
              // Note: toast is not available here, but console error is logged
            } else {
              console.error('[Library] Storage write failed:', e);
            }
          }
        },
        removeItem: (name: string) => {
          if (typeof localStorage === 'undefined') return;
          try {
            localStorage.removeItem(name);
          } catch (e) {
            console.error('[Library] Storage remove failed:', e);
          }
        },
      },
      partialize: state => ({
        libraries: state.libraries,
        items: state.items,
        searches: state.searches,
      }),
    }
  )
);

// ============================================================================
// The file of an old sample
// ============================================================================

/** The file behind a row of the old app, when this computer still has it and may read it. Never asks for permission. */
export async function getItemFile(itemId: string): Promise<File | null> {
  const item = useLibraryStore.getState().items[itemId];
  if (!item || !item.handleKey) return null;

  try {
    const handle = await idbGet<FileSystemFileHandle>(item.handleKey);
    if (!handle) return null;

    const hasPermission = await verifyPermission(handle, false);
    if (!hasPermission) return null;

    return handle.getFile();
  } catch {
    return null;
  }
}
