/**
 * File System Access API helpers: whether the browser has it, handles kept in
 * IndexedDB, and permission to use one.
 */

import { get, set, del } from 'idb-keyval';

// ============================================================================
// Type Declarations for File System Access API
// ============================================================================

// Extend Window interface for File System Access API
declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
    }) => Promise<FileSystemDirectoryHandle>;
  }

  interface FileSystemHandle {
    queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
    requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  }
}

// ============================================================================
// Feature Detection
// ============================================================================

/**
 * Check if File System Access API is supported
 */
export function isFileSystemAccessSupported(): boolean {
  return 'showDirectoryPicker' in window;
}

// ============================================================================
// Handle Storage (IndexedDB)
// ============================================================================

const HANDLE_STORE_PREFIX = 'openjammer-fs-handle-';

/**
 * Store a FileSystemDirectoryHandle in IndexedDB for persistence
 */
export async function persistHandle(
  name: string,
  handle: FileSystemDirectoryHandle
): Promise<void> {
  const key = HANDLE_STORE_PREFIX + name;
  await set(key, handle);
}

/**
 * Restore a FileSystemDirectoryHandle from IndexedDB
 */
export async function restoreHandle(
  name: string
): Promise<FileSystemDirectoryHandle | null> {
  const key = HANDLE_STORE_PREFIX + name;
  try {
    const handle = await get<FileSystemDirectoryHandle>(key);
    return handle || null;
  } catch (err) {
    console.warn('[FileSystemAccess] Failed to restore handle:', name, err);
    return null;
  }
}

/**
 * Remove a stored handle
 */
export async function removeHandle(name: string): Promise<void> {
  const key = HANDLE_STORE_PREFIX + name;
  await del(key);
}

// ============================================================================
// Permission Handling
// ============================================================================

/**
 * Verify and optionally request permission for a handle
 */
export async function verifyPermission(
  handle: FileSystemDirectoryHandle | FileSystemFileHandle,
  requestIfNeeded = true,
  mode: 'read' | 'readwrite' = 'read'
): Promise<boolean> {
  const options = { mode };

  // Check if we already have permission
  if (handle.queryPermission) {
    if ((await handle.queryPermission(options)) === 'granted') {
      return true;
    }
  }

  // Request permission if allowed (requires user gesture)
  if (requestIfNeeded && handle.requestPermission) {
    try {
      if ((await handle.requestPermission(options)) === 'granted') {
        return true;
      }
    } catch {
      // User cancelled or no user gesture
      return false;
    }
  }

  return false;
}
