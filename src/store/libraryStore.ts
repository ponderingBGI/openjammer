/**
 * Library Store - what the person says of the samples the library shows: a
 * name, tags, pinned tags, the trash. The samples themselves are the engine's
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
}

// ============================================================================
// Tag Color Generation
// ============================================================================

export function getTagColor(tagName: string): string {
  // Hash string to number
  let hash = 0;
  for (let i = 0; i < tagName.length; i++) {
    hash = tagName.charCodeAt(i) + ((hash << 5) - hash);
  }
  // Convert to hue (0-360)
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 60%, 70%)`;
}

// ============================================================================
// Store Interface
// ============================================================================

interface LibraryStore {
  /** The old app's folders: never read, kept so that a write does not take them out of storage. */
  libraries: Record<string, unknown>;
  items: Record<string, LibraryItem>;

  // Tag Management
  pinnedTags: string[];
  allTags: string[];

  // Actions - Item Management
  updateItem: (itemId: string, updates: Partial<LibraryItem>) => void;

  // Actions - Tag Management
  createTag: (name: string) => void;
  pinTag: (tag: string) => void;
  unpinTag: (tag: string) => void;
  addTagToItem: (itemId: string, tag: string) => void;
  removeTagFromItem: (itemId: string, tag: string) => void;
  computeAllTags: () => void;

  // Trash management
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
      pinnedTags: [],
      allTags: [],

      // ========================================
      // Item Management
      // ========================================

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

      // ========================================
      // Tag Management
      // ========================================

      createTag: (name: string) => {
        const trimmedName = name.trim();
        if (!trimmedName) return;

        set(state => {
          if (state.allTags.includes(trimmedName)) {
            return state; // Tag already exists
          }
          return {
            allTags: [...state.allTags, trimmedName].sort(),
          };
        });
      },

      pinTag: (tag: string) => {
        set(state => {
          if (state.pinnedTags.includes(tag)) {
            return state; // Already pinned
          }
          return {
            pinnedTags: [...state.pinnedTags, tag],
          };
        });
      },

      unpinTag: (tag: string) => {
        set(state => ({
          pinnedTags: state.pinnedTags.filter(t => t !== tag),
        }));
      },

      addTagToItem: (itemId: string, tag: string) => {
        // Single atomic update for both item and allTags to avoid race conditions
        set(state => {
          const item = state.items[itemId];
          if (!item) {
            console.warn(`[Library] addTagToItem: item ${itemId} not found`);
            return state;
          }
          if (item.tags.includes(tag)) {
            return state; // Tag already exists
          }

          const newAllTags = state.allTags.includes(tag)
            ? state.allTags
            : [...state.allTags, tag].sort();

          return {
            items: {
              ...state.items,
              [itemId]: { ...item, tags: [...item.tags, tag] },
            },
            allTags: newAllTags,
          };
        });
      },

      removeTagFromItem: (itemId: string, tag: string) => {
        // Atomic update to avoid stale closure issues
        set(state => {
          const item = state.items[itemId];
          if (!item) {
            console.warn(`[Library] removeTagFromItem: item ${itemId} not found`);
            return state;
          }
          if (!item.tags.includes(tag)) {
            return state; // Tag doesn't exist, nothing to remove
          }
          return {
            items: {
              ...state.items,
              [itemId]: { ...item, tags: item.tags.filter(t => t !== tag) },
            },
          };
        });
      },

      computeAllTags: () => {
        const items = get().items;
        const tagSet = new Set<string>();

        for (const item of Object.values(items)) {
          for (const tag of item.tags) {
            tagSet.add(tag);
          }
        }

        set({ allTags: Array.from(tagSet).sort() });
      },

      // ========================================
      // Trash Management
      // ========================================

      trashItem: (itemId: string) => {
        // addTagToItem already handles "tag exists" and "item not found" cases atomically
        get().addTagToItem(itemId, 'trash');
      },

      restoreItem: (itemId: string) => {
        // removeTagFromItem already handles "tag doesn't exist" and "item not found" cases atomically
        get().removeTagFromItem(itemId, 'trash');
      },
    }),
    {
      name: 'openjammer-library',
      // Custom storage with error handling for quota exceeded (I8)
      storage: {
        getItem: (name: string) => {
          try {
            const value = localStorage.getItem(name);
            return value ? JSON.parse(value) : null;
          } catch (e) {
            console.error('[Library] Storage read failed:', e);
            return null;
          }
        },
        setItem: (name: string, value: unknown) => {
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
        pinnedTags: state.pinnedTags,
      }),
      onRehydrateStorage: () => (state) => {
        // Recompute allTags from persisted items after rehydration
        if (state) {
          state.computeAllTags();
        }
      },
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
