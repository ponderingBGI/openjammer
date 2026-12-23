/**
 * Test setup file, loaded before every test file (bunfig.toml)
 *
 * This file runs before all tests and sets up the testing environment.
 */

import { beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

// Mock localStorage
const localStorageMock = (() => {
    let store: Record<string, string> = {};
    return {
        getItem: vi.fn((key: string) => store[key] ?? null),
        setItem: vi.fn((key: string, value: string) => {
            store[key] = value;
        }),
        removeItem: vi.fn((key: string) => {
            delete store[key];
        }),
        clear: vi.fn(() => {
            store = {};
        }),
        get length() {
            return Object.keys(store).length;
        },
        key: vi.fn((index: number) => Object.keys(store)[index] ?? null),
    };
})();

Object.defineProperty(window, 'localStorage', {
    value: localStorageMock,
});

// Reset localStorage mock before each test
beforeEach(() => {
    localStorageMock.clear();
    vi.clearAllMocks();
    // The test run has no engine for a page (no build, no WebAssembly): each test
    // starts on a page that follows an engine behind a door (`?core=1`,
    // `core/coreSwitch.ts`), and one about the engine in the page says so.
    window.history.replaceState(null, '', '/?core=1');
});

// Mock matchMedia
Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
    })),
});

// jsdom lets only a pointer that is really down be held, and one in a test never
// is: `setPointerCapture` would throw in the middle of a press.
HTMLElement.prototype.setPointerCapture = () => {};
HTMLElement.prototype.releasePointerCapture = () => {};
HTMLElement.prototype.hasPointerCapture = () => false;

// jsdom ships no ResizeObserver; the windowed DevLog list (and any other
// size-aware component) needs one to mount. A no-op observer is enough for tests.
if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverStub {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    }
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}
