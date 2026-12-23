/**
 * File System Access API: permission to use a file's handle.
 */

// ============================================================================
// Type Declarations for File System Access API
// ============================================================================

declare global {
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
