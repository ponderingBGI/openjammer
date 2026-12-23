import { expect, test, type Page } from '@playwright/test';
import type { Arrangement } from '../../src/song/types';
import { editsSaved, loadCoreFixture as loadFixture, needsPageCore, pageCoreReady, showArrangement, snapshot, skipWithoutPageFiles } from './coreSupport';

/**
 * J6 on the core, in a page: an ask and the person's own edits share one undo
 * history. The bridge's scripted model stands in for the service; its calls
 * go the way every ask's calls go. They land in the song the engine keeps, so
 * after the undos and the next ask, a reload brings back what the history left.
 */
needsPageCore();

type Call = { name: string; args: Record<string, unknown> };

const callBridge = <T>(page: Page, method: string, arg?: unknown) => page.evaluate(
    ({ method, arg }) => {
        const api = (window as unknown as { __openjammerE2E: Record<string, (...args: unknown[]) => unknown> }).__openjammerE2E;
        return api[method]!(...(arg === undefined ? [] : [arg])) as T;
    },
    { method, arg },
);

test('@journey J6 Agent Session on the core — agent and human share one undo history', async ({ page }) => {
    test.setTimeout(120_000);
    await loadFixture(page, 'firstLight');

    const said = await callBridge<Promise<string>>(page, 'ask', {
        words: 'Build me eight bars with notes, quantize them, and set the gain.',
        says: 'Built and mixed eight bars.',
        calls: [
            { name: 'edit_song', args: { verbs: [
                { kind: 'addSource', source: { id: 'agent-source', kind: 'midi', name: 'Agent eight bars', lengthTick: 30_720, notes: [] } },
                { kind: 'addTrack', index: 99, track: { id: 'agent-track', ref: 'agent-track', name: 'Agent 8 bars', clips: [{ id: 'agent-clip', sourceId: 'agent-source', startTick: 0, lengthTick: 30_720 }] } },
            ] } },
            { name: 'edit_song', args: { ops: [
                { op: 'drawNote', clipId: 'agent-clip', note: { id: 'agent-note-1', tick: 35, durTick: 480, pitch: 60, vel: 96 } },
                { op: 'drawNote', clipId: 'agent-clip', note: { id: 'agent-note-2', tick: 995, durTick: 480, pitch: 64, vel: 94 } },
                { op: 'drawNote', clipId: 'agent-clip', note: { id: 'agent-note-3', tick: 1955, durTick: 960, pitch: 67, vel: 92 } },
                { op: 'quantizeNotes', targets: ['agent-note-1', 'agent-note-2', 'agent-note-3'], grid: 240, strength: 100 },
                { op: 'setTrackGain', trackId: 'agent-track', gainDb: -4.5 },
            ] } },
        ] satisfies Call[],
    });
    expect(said).toBe('Built and mixed eight bars.');

    let document = await snapshot(page) as Arrangement;
    expect(document.tracks.find((track) => track.id === 'agent-track')?.gainDb).toBe(-4.5);
    expect(document.sources?.['agent-source']?.kind === 'midi' && document.sources['agent-source'].notes.map((note) => note.tick)).toEqual([0, 960, 1920]);

    // Human undo uses the same surface keybinding and reverses the two
    // agent's edits in the order of the shared history.
    await page.locator('[data-surface-root="arrangement"]').click({ position: { x: 8, y: 8 } });
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    document = await snapshot(page) as Arrangement;
    expect(document.tracks.some((track) => track.id === 'agent-track')).toBe(false);
    expect(document.sources?.['agent-source']).toBeUndefined();

    // What an agent hears back from its read is the live song after the undos, not the one it built.
    const { ok, text } = await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('read_song', {}));
    expect(ok).toBe(true);
    expect(text, 'the agent reads no agent track after the undos').not.toContain('Agent 8 bars');
    for (const track of document.tracks) expect(text, `the agent reads the surviving track ${track.name}`).toContain(track.name);

    await callBridge<Promise<string>>(page, 'ask', {
        words: 'Slower, and the lead a little quieter.',
        says: 'Slower, with a quieter lead.',
        calls: [{ name: 'edit_song', args: { verbs: [{ kind: 'setTempo', tempoBpm: 92 }, { kind: 'setTrackGain', trackId: 'first-light-lead', gainDb: -6 }] } }] satisfies Call[],
    });
    document = await snapshot(page) as Arrangement;
    expect(document.tempoBpm).toBe(92);

    const history = await callBridge<{ cursor: number; entries: number; scopes: string[] }>(page, 'history');
    expect(history.cursor).toBe(1);
    expect(history.entries).toBe(1); // continuing after undo truncates the redo branch
    expect(history.scopes).toEqual(['arrangement']);

    // What follows is about what the page keeps: a browser that lets it keep no files plays unsaved.
    await skipWithoutPageFiles(page);
    // The engine keeps what the shared history left: no agent track, the new tempo and gain.
    await editsSaved(page);
    await page.reload();
    await pageCoreReady(page);
    await showArrangement(page);
    await expect.poll(async () => ((await snapshot(page)) as Arrangement).tempoBpm, { timeout: 20_000 }).toBe(92);
    document = await snapshot(page) as Arrangement;
    expect(document.tracks.some((track) => track.name === 'Agent 8 bars')).toBe(false);
    expect(document.tracks.find((track) => track.name === 'Lead')?.gainDb).toBe(-6);
});
