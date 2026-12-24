/**
 * File System Access API: what TypeScript does not know of it, and permission
 * to use a handle.
 */

// ============================================================================
// Type Declarations for File System Access API
// ============================================================================

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite'; startIn?: 'music' }) => Promise<FileSystemDirectoryHandle>;
    /** Chrome and Edge: tells what changes in a folder. */
    FileSystemObserver?: new (changed: (records: ReadonlyArray<{ relativePathComponents: readonly string[]; relativePathMovedFrom?: readonly string[] | null }>) => void) => {
      observe(handle: FileSystemHandle, options?: { recursive?: boolean }): Promise<void>;
      disconnect(): void;
    };
  }
  interface FileSystemDirectoryHandle {
    values(): AsyncIterableIterator<FileSystemHandle>;
  }
  interface DataTransferItem {
    getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
  }
  interface FileSystemHandle {
    queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
    requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  }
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

  // Firefox and Safari know only the page's own folders, which need no asking
  if (!handle.queryPermission) return true;

  // Check if we already have permission
  if ((await handle.queryPermission(options)) === 'granted') return true;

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
