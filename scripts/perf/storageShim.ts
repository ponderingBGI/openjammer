/**
 * Minimal in-memory Web Storage shim for headless Bun CLI benchmark scripts
 * that import browser store modules (`inTime.ts`, `libraryStore.ts`, etc.).
 * Only installs when `localStorage` / `sessionStorage` are absent.
 */

function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
        get length() {
            return map.size;
        },
        clear() {
            map.clear();
        },
        getItem(key: string) {
            return map.get(key) ?? null;
        },
        key(index: number) {
            return [...map.keys()][index] ?? null;
        },
        removeItem(key: string) {
            map.delete(key);
        },
        setItem(key: string, value: string) {
            map.set(key, String(value));
        },
    };
}

if (typeof globalThis.localStorage === 'undefined') {
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true });
}
if (typeof globalThis.sessionStorage === 'undefined') {
    Object.defineProperty(globalThis, 'sessionStorage', { value: createMemoryStorage(), configurable: true });
}
