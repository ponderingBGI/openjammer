import { describe, it, expect, vi } from 'vitest';

// Mock the idb-keyval module
vi.mock('idb-keyval', () => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  keys: vi.fn().mockResolvedValue([]),
}));

// Import after mocking
import { isFileSystemAccessSupported } from '../fileSystemAccess';

describe('fileSystemAccess', () => {
  describe('Feature Detection', () => {
    it('should detect File System Access API support', () => {
      // In test environment, this will be false since showDirectoryPicker doesn't exist
      const result = isFileSystemAccessSupported();
      expect(typeof result).toBe('boolean');
    });
  });
});
