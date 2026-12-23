import { afterEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useWebProject } from '../../../core/web/webProjectStore';
import { exportName } from '../projectName';

const page = (at: string) => window.history.replaceState(null, '', at);
const serves = (patch: string) => useCoreRuntime.setState({ engine: { state: 'stopped', patch } });

afterEach(() => {
    page('/');
    useWebProject.setState({ name: null });
    useCoreRuntime.setState({ engine: undefined });
    localStorage.clear();
});

describe('the name an export starts with', () => {
    it('is the project the page keeps', () => {
        page('/?core=web');
        expect(exportName('Song')).toBe('Song');
        useWebProject.setState({ name: 'Night set' });
        expect(exportName('Song')).toBe('Night set');
    });

    it('is the patch the desktop app serves, without its ending', () => {
        page('/?core=1&desktop=1');
        serves('C:\\music\\Night set\\Night set.oj');
        expect(exportName('Song')).toBe('Night set');
        serves('');
        expect(exportName('Song')).toBe('Song');
    });

    it('is the song’s own while nobody named the project, or the engine names none', () => {
        page('/?core=web');
        for (const name of ['Untitled', 'Song 2']) {
            useWebProject.setState({ name });
            expect(exportName('First Light')).toBe('First Light');
        }
        page('/?core=1&desktop=1');
        serves('/home/me/Documents/OpenJammer/Untitled/Untitled.oj');
        expect(exportName('First Light')).toBe('First Light');
        useCoreRuntime.setState({ engine: undefined });
        expect(exportName('First Light')).toBe('First Light');
    });

    it('is never what the old app left stored', () => {
        page('/?core=web');
        localStorage.setItem('openjammer-project', JSON.stringify({ state: { name: 'Old folder', handleKey: 'k' }, version: 0 }));
        expect(exportName('Song')).toBe('Song');
        expect(localStorage.getItem('openjammer-project')).toContain('Old folder');
    });
});
