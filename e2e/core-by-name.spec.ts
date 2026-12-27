import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, loudness, needsPageCore } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';

/** What a hand does to the song all the time, done by its name in the field (`src/components/Ask/songCommands.ts`). */

needsPageCore();

const pill = (page: Page, name: string) => page.getByRole('group', { name: 'Transport' }).getByRole('button', { name, exact: true });

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }> } } } };
/** What the clock of the song is set to. */
const clock = (page: Page, input: string) => page.evaluate((input) => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].find(({ kind }) => kind === 'ctl.transport')?.sets.get(input), input);

async function byName(page: Page, words: string, title = words): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await expect(page.getByRole('dialog', { name: 'Ask' }).getByRole('option').first()).toContainText(title, { ignoreCase: true });
    await page.keyboard.press('Enter');
    // Its own list: a card that was just added may have one too.
    await expect(page.getByRole('dialog', { name: 'Ask' })).toHaveCount(0);
}

test('the first tempo of a project stays, and the song plays, stops, clicks and is taken back by name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await byName(page, '90 bpm', 'Tempo 90');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();
    // The clock the song brings with it, made at the same time, keeps it.
    await expect.poll(() => clock(page, 'bpm')).toBe('90');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();

    await byName(page, 'tempo');
    await page.getByRole('spinbutton', { name: 'Tempo in BPM' }).fill('75');
    await page.keyboard.press('Enter');
    await expect(pill(page, 'Tempo 75 BPM')).toBeVisible();
    await byName(page, 'undo');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();

    await byName(page, 'metronome');
    await expect(pill(page, 'Metronome')).toHaveAttribute('aria-pressed', 'true');
    await byName(page, 'play');
    await expect(pill(page, 'Stop')).toBeVisible();
    await byName(page, 'stop');
    await expect(pill(page, 'Play')).toBeVisible();
});

test('a file is opened by name, as the card that plays it', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const wav = Buffer.alloc(44 + 9_600);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + 9_600, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(48_000, 24); wav.writeUInt32LE(96_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(9_600, 40);
    const cards = page.locator('[data-canvas-node-root]');
    const before = await cards.count();
    const chosen = page.waitForEvent('filechooser');
    await byName(page, 'import', 'Open file');
    await (await chosen).setFiles({ name: 'Kick.wav', mimeType: 'audio/wav', buffer: wav });
    await expect(cards).toHaveCount(before + 1);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(cards).toHaveCount(before);
});

test('what was just played is put on the grid, turned up and exported by name, before anybody made a clip of it', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await keyboardOn(page);
    for (let i = 0; i < 3; i++) await page.keyboard.press('KeyZ', { delay: 180 });
    await page.keyboard.press('Escape');
    const clips = page.locator('[data-clip-id]');
    await expect(clips).toHaveCount(0);
    await byName(page, 'quantize');
    await expect(clips).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(clips).toHaveCount(0);

    await keyboardOn(page);
    await page.keyboard.press('KeyC', { delay: 180 });
    await page.keyboard.press('Escape');
    const file = page.waitForEvent('download');
    await byName(page, 'export');
    expect((await file).suggestedFilename()).toMatch(/\.wav$/);
    await expect(clips).toHaveCount(1);
});

test('chords go before the instrument by their name, and when they go the cable closes', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> } } } };
    const patch = () => page.evaluate(() => {
        const { nodes, wires } = (window as unknown as Core).__ojCore.session.patch;
        return { kinds: [...nodes].map(([id, { kind }]) => `${id} ${kind}`), wires: [...wires].map(([to, from]) => `${from} > ${to}`) };
    });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    const before = await patch();
    const played = before.wires.find((wire) => wire.startsWith('keys.notes > '))!.split(' > ')[1]!;

    await byName(page, 'chords', 'chord');
    await expect.poll(async () => (await patch()).wires).toEqual(expect.arrayContaining(['keys.notes > chord.notes', `chord.notes > ${played}`]));
    const chord = page.locator('[data-canvas-node-root="chord"]');
    await expect(chord).toBeVisible();
    await page.waitForTimeout(600);
    await page.screenshot({ path: test.info().outputPath('chords.png') });
    await expect(chord.getByRole('tab', { name: 'Major' })).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Delete');
    await expect(chord).toHaveCount(0);
    await expect.poll(async () => (await patch()).wires.sort()).toEqual([...before.wires].sort());
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await patch()).wires).toEqual(expect.arrayContaining(['keys.notes > chord.notes', `chord.notes > ${played}`]));

    // In the key of the song, and one string after the other.
    await page.keyboard.press('Delete');
    await expect(chord).toHaveCount(0);
    await byName(page, 'a minor');
    await byName(page, 'strum');
    const strum = page.locator('[data-canvas-node-root="strum"]');
    await expect(strum.getByRole('tab', { name: 'Minor' })).toHaveAttribute('aria-selected', 'true');
    await expect(strum).toContainText('Strum');
});

test('playing together opens by its name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await byName(page, 'share');
    await expect(page.getByRole('region', { name: 'Share' })).toBeVisible();
});

test('a track is muted and the meter set by name, and a card is named and brought up', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    // The song begins with its first Play, and its track with it.
    await byName(page, 'play');
    await byName(page, 'stop');
    await byName(page, 'mute synth');
    await expect(page.getByRole('button', { name: 'Mute Synth' })).toHaveAttribute('aria-pressed', 'true');
    await byName(page, 'unmute synth');
    await expect(page.getByRole('button', { name: 'Mute Synth' })).toHaveAttribute('aria-pressed', 'false');
    await byName(page, '3/4');
    await expect.poll(() => clock(page, 'per_bar')).toBe('3');

    // With none chosen, E is for the card the pointer is on.
    const speaker = page.locator('[data-canvas-node-root="out"] .oj-node').first();
    await page.keyboard.press('Escape');
    const small = (await speaker.boundingBox())!;
    await page.mouse.move(small.x + small.width / 2, small.y + 12);
    await page.keyboard.press('e');
    await expect.poll(async () => (await speaker.boundingBox())!.width).toBeGreaterThan(small.width * 1.15);
    await byName(page, 'rename');
    await page.keyboard.type('Left wall');
    await page.keyboard.press('Enter');
    await expect(speaker).toContainText('Left wall');
});

test('what was just kept is what the next words are about, not the card that is chosen', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const cards = page.locator('[data-canvas-node-root]');
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 60, y: 12 } });
    const before = await cards.count();
    await keyboardOn(page);
    for (const key of ['z', 'c', 'b']) await page.keyboard.press(key, { delay: 80 });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    const clips = page.locator('[data-clip-id]');
    await expect(clips).toHaveCount(1);
    await byName(page, 'duplicate', 'Duplicate clip');
    await expect(clips).toHaveCount(2);
    expect(await cards.count()).toBe(before);
});

test('a copy of a card is heard beside the first, and one of an effect behind it', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    type Core = { __ojCore: { session: { patch: { wires: Map<string, string> } } } };
    const wires = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} > ${to}`));
    const card = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    const before = (await wires()).sort();

    await card('synth').click({ position: { x: 60, y: 12 } });
    await byName(page, 'duplicate');
    await expect.poll(wires).toEqual(expect.arrayContaining(['synth.audio > mix.a', 'synth2.audio > mix.b', 'mix.audio > out.audio']));
    await expect.poll(async () => (await card('synth2').boundingBox())!.y - (await card('synth').boundingBox())!.y).toBeGreaterThan(60);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await wires()).sort()).toEqual(before);

    await page.keyboard.press('Escape');
    await byName(page, 'reverb');
    await expect(card('reverb')).toBeVisible();
    await byName(page, 'duplicate');
    await expect.poll(wires).toEqual(expect.arrayContaining(['reverb.audio > reverb2.audio', 'reverb2.audio > out.audio']));
});

test('a song is named, left for another and opened by its name, and what was played in it is still there', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await keyboardOn(page);
    for (const key of ['z', 'c', 'b']) await page.keyboard.press(key, { delay: 80 });
    await page.keyboard.press('Escape');
    const ink = page.locator('.arrangement-ink');
    await expect(ink).toHaveCount(1);
    const name = page.getByTestId('web-project-name');
    await byName(page, 'rename project');
    await page.keyboard.type('Night drive');
    await page.keyboard.press('Enter');
    await expect(name).toHaveText('Night drive');

    await byName(page, 'new project');
    await expect(name).toHaveText('Song 2', { timeout: 30_000 });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await expect(ink).toHaveCount(0);

    await byName(page, 'night drive');
    await expect(name).toHaveText('Night drive', { timeout: 30_000 });
    await expect(ink).toHaveCount(1, { timeout: 30_000 });
    // Drawn, so it is heard: Play takes it into the song.
    await byName(page, 'play');
    await expect(page.locator('[data-clip-id]')).toHaveCount(1);
});

test('a card is opened, muted and taken out by its name, and a new track is something to play', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await byName(page, 'piano');
    const piano = page.locator('[data-canvas-node-root="piano"]');
    await expect(piano).toBeVisible();
    await page.keyboard.press('Escape');
    const small = (await piano.boundingBox())!;
    await byName(page, 'go to piano', 'Open Piano');
    await expect.poll(async () => (await piano.boundingBox())!.width).toBeGreaterThan(small.width * 1.2);
    await byName(page, 'mute speaker');
    await expect(page.getByRole('button', { name: 'Unmute speaker' })).toBeAttached();
    await byName(page, 'remove the piano', 'Remove Piano');
    await expect(piano).toHaveCount(0);
    await byName(page, 'undo');
    await expect(piano).toHaveCount(1);

    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('new track');
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: 'Drums' }).click();
    await expect(page.locator('[data-canvas-node-root="drums"]')).toBeVisible();
});

test('two cards, or a card and what goes on it, by their names', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    type Core = { __ojCore: { session: { patch: { wires: Map<string, string>; nodes: Map<string, { kind: string }> } } } };
    const wires = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} > ${to}`));
    const kind = (id: string) => page.evaluate((id) => (window as unknown as Core).__ojCore.session.patch.nodes.get(id)?.kind, id);
    await byName(page, 'drums');
    await expect.poll(wires).toContain('drums.audio > mix.b');

    // The drums were added last and are chosen: the words say another.
    await byName(page, 'put reverb on the synth', 'Reverb on Synth');
    await expect.poll(wires).toEqual(expect.arrayContaining(['synth.audio > reverb.audio', 'reverb.audio > mix.a', 'drums.audio > mix.b']));
    // Without a word between them too, whichever comes first.
    await byName(page, 'delay drums', 'Delay on Drums');
    await expect.poll(wires).toContain('drums.audio > delay.audio');
    await byName(page, 'drums chorus', 'Chorus on Drums');
    await expect.poll(wires).toContain('drums.audio > chorus.audio');
    await byName(page, 'replace synth with piano');
    await expect.poll(() => kind('synth')).toBe('instrument.piano');
    expect(await wires()).toContain('synth.audio > reverb.audio');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toContainText('Piano');
    // Any guitar is one.
    await byName(page, 'replace piano with guitar', 'Electric guitar');
    await expect.poll(() => kind('synth')).toBe('instrument.guitar');

    // A cable that was pulled out is plugged in again.
    await page.locator('[data-canvas-node-root="drums"]').click({ position: { x: 60, y: 10 } });
    await byName(page, 'unplug');
    await expect.poll(async () => (await wires()).some((wire) => wire.includes('drums'))).toBe(false);
    await byName(page, 'connect drums to speaker');
    await expect.poll(async () => (await wires()).some((wire) => wire.startsWith('drums.audio > '))).toBe(true);
});

test('more and less of something, and brighter or darker, one step at a time', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    type Core = { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } };
    const set = (id: string, port: string) => page.evaluate(([id, port]) => (window as unknown as Core).__ojCore.session.patch.nodes.get(id!)?.sets.get(port!), [id, port]);
    await byName(page, 'brighter', 'Turn up tone of Synth');
    await expect.poll(() => set('synth', 'tone')).toBe('0.2');
    await byName(page, 'reverb on synth');
    await byName(page, 'more reverb', 'Turn up mix of Reverb');
    await expect.poll(() => set('reverb', 'mix')).toBe('0.4');
    await byName(page, 'undo');
    await expect.poll(() => set('reverb', 'mix')).toBeUndefined();
});

test('the keyboard plays on when undo takes away what it was on', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    type Core = { __ojCore: { session: { patch: { wires: Map<string, string> } } } };
    const played = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].flatMap(([to, from]) => (from === 'keys.notes' ? [to] : [])));
    await byName(page, 'drums');
    await expect.poll(played).toEqual(['drums.notes']);
    await byName(page, 'duplicate synth');
    await expect.poll(played).toContain('synth2.notes');
    await byName(page, 'undo');
    await expect.poll(played).toEqual(['drums.notes']);
});

test('dark for a stage and light again', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-primary'));
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    const light = await ground();
    // A setting is changed in its row, which says to what, and stays there.
    const turn = async (words: string, to: string) => {
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type(words);
        await expect(page.getByRole('option', { name: new RegExp(`^Theme, .*to ${to}$`) })).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Enter');
        await expect(page.getByRole('option', { name: `Theme, ${to}`, exact: true })).toBeVisible();
        // One step back at a time: the words, then the field.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Ask' })).toHaveCount(0);
    };
    await turn('dark mode', 'Dark');
    await expect.poll(ground).not.toBe(light);
    await turn('light mode', 'Light');
    await expect.poll(ground).toBe(light);
});

test('what is recorded goes into the track of the instrument the keyboard plays, not over another part', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    type Drawn = { __openjammerE2E: { graphSnapshot(): { connections: { sourceNodeId: string; sourcePortId: string; targetNodeId: string }[] } } };
    /** The keyboard goes to an instrument that was added once its sound is there. */
    const inHand = (instrument: string) => expect.poll(() => page.evaluate(() => (window as unknown as Drawn).__openjammerE2E.graphSnapshot().connections
        .filter((cable) => cable.sourceNodeId === 'keys' && cable.sourcePortId === 'notes').map((cable) => cable.targetNodeId)), { timeout: 30_000 }).toEqual([instrument]);
    await byName(page, 'piano');
    await inHand('piano');
    await keyboardOn(page);
    for (const key of ['KeyZ', 'KeyV']) await page.keyboard.press(key, { delay: 180 });
    await page.keyboard.press('Escape');
    await byName(page, 'quantize');
    const all = page.locator('.arrangement-clip[data-clip-id]');
    await expect(all).toHaveCount(1);

    await byName(page, 'strings');
    await inHand('strings');
    await byName(page, 'record');
    await expect(pill(page, 'Stop')).toBeVisible();
    await keyboardOn(page);
    await page.waitForTimeout(2_300);
    for (const key of ['KeyZ', 'KeyV']) await page.keyboard.press(key, { delay: 250 });
    await page.keyboard.press('Escape');
    // Seen while it is played, before the take is over.
    await expect(page.locator('.arrangement-record-ghost > span')).toHaveCount(2);
    await byName(page, 'stop');
    await expect(all).toHaveCount(2);
    const heights = await all.evaluateAll((found) => found.map((clip) => Math.round(clip.getBoundingClientRect().y)));
    expect(new Set(heights).size).toBe(2);

    await byName(page, 'record piano');
    await expect(pill(page, 'Stop')).toBeVisible();
    // It alone, and the keyboard is on it: what is played now is seen in its lane, and in no other.
    await inHand('piano');
    await keyboardOn(page);
    await page.waitForTimeout(2_300);
    await page.keyboard.press('KeyZ', { delay: 250 });
    await page.keyboard.press('Escape');
    const taken = page.locator('.arrangement-record-ghost > span');
    await expect(taken).toHaveCount(1);
    await expect(page.locator('.arrangement-track').filter({ has: page.locator('.arrangement-track__name', { hasText: 'Piano' }) }).locator('.arrangement-record-ghost > span')).toHaveCount(1);
    await byName(page, 'stop');
});

test('the notes just played open in the piano roll, their track is renamed and nothing stays chosen, by name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await keyboardOn(page);
    for (const key of ['KeyZ', 'KeyV']) await page.keyboard.press(key, { delay: 180 });
    await page.keyboard.press('Escape');
    await byName(page, 'piano roll');
    const track = page.locator('.arrangement-track').first();
    await expect(track).toHaveClass(/is-open/);
    await page.keyboard.press('Escape');
    await expect(track).not.toHaveClass(/is-open/);

    await track.locator('.arrangement-track__name').click();
    await byName(page, 'rename track', 'rename');
    await page.keyboard.type('Verse lead');
    await page.keyboard.press('Enter');
    await expect(track.locator('.arrangement-track__name')).toHaveText('Verse lead');

    await expect(track).toHaveClass(/is-selected/);
    await byName(page, 'deselect');
    await expect(track).not.toHaveClass(/is-selected/);
    await byName(page, 'hide timeline');
    await expect(track).toBeHidden();
    await byName(page, 'mixer', 'timeline');
    await expect(track).toBeVisible();
});

test('a track is doubled with an instrument of its own by name and by key, and goes into a group with the first', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await keyboardOn(page);
    await page.keyboard.press('KeyZ', { delay: 180 });
    await page.keyboard.press('Escape');
    await byName(page, 'quantize');
    const names = page.locator('.arrangement-track__name');
    const voices = () => page.evaluate(() => {
        const { nodes, wires } = (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> } } } }).__ojCore.session.patch;
        return [...wires].flatMap(([to, from]) => (nodes.get(from.split('.')[0]!)?.kind === 'timeline.track' && from.endsWith('.notes') ? [nodes.get(to.split('.')[0]!)?.kind] : []));
    });
    await expect.poll(voices).toEqual(['instrument.synth']);
    const before = await names.count();
    await names.first().click();
    await byName(page, 'duplicate track');
    await expect(names).toHaveCount(before + 1);
    await expect(names.nth(1)).toHaveText('Synth 2');
    await expect.poll(voices).toEqual(['instrument.synth', 'instrument.synth']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(names).toHaveCount(before);
    await expect.poll(voices).toEqual(['instrument.synth']);

    await names.first().click();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(names.nth(1)).toHaveText('Synth 2');
    await names.first().click({ modifiers: ['ControlOrMeta'] });
    await byName(page, 'group tracks');
    await expect(names).toHaveCount(before + 2);
    await names.nth(1).click();
    await byName(page, 'automation');
    await expect(page.locator('.arrangement-automation__header').first()).toBeVisible();
});

test('a track goes to a side and the song fades out, as it is said', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<unknown> } }).__openjammerE2E.agentTool('edit', { lines: 'track riff -> synth\nnotes riff 1 x2 C3 E3 G3 E3\ntempo 240' }));
    await expect(page.locator('.arrangement-track__name').first()).toHaveText('Riff');
    await byName(page, 'pan riff left', 'Pan Riff 30% left');
    await expect(page.getByRole('slider', { name: 'Riff pan' })).toHaveAttribute('aria-valuetext', '30% left');
    await byName(page, 'fade out', 'Fade the song out');
    const line = page.locator('.arrangement-automation__header');
    await expect(line).toHaveCount(1);
    await expect(line).toContainText('0.0 dB');
    await byName(page, 'go to the end');
    await expect(line).toContainText('−∞ dB');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line).toHaveCount(0);
});

test('a looper is recorded on, stopped and cleared by name, and the next instrument is laid over its loop', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await keyboardOn(page);
    await byName(page, 'looper');
    const loop = page.locator('[data-looper-state]');
    await expect(loop).toHaveAttribute('data-looper-state', '0');
    await byName(page, 'record looper');
    await page.keyboard.press('KeyZ', { delay: 300 });
    await byName(page, 'stop recording');
    await expect(loop).toHaveAttribute('data-looper-state', '3');

    await byName(page, 'bass');
    const layers = loop.getByRole('button', { name: /^Layer/ });
    const before = await layers.count();
    await byName(page, 'overdub looper', 'record looper');
    await page.keyboard.press('KeyZ', { delay: 300 });
    await byName(page, 'stop recording');
    // A round in which nothing is heard is not kept: the bass is in it.
    await expect.poll(() => layers.count()).toBeGreaterThan(before);

    await byName(page, 'stop looper');
    await expect(loop).toHaveAttribute('data-looper-state', '5');
    await byName(page, 'clear the looper', 'clear looper');
    await expect(loop).toHaveAttribute('data-looper-state', '0');
});

test('a part of the song is looped, doubled and taken out by its name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<unknown> } }).__openjammerE2E.agentTool('edit', {
        lines: 'track riff -> synth\nnotes riff 1 x8 C3 E3 G3 E3\nsection 1 4 Verse\nsection 5 8 Chorus',
    }));
    const parts = (names: string[]) => expect.poll(() => page.locator('.arrangement-section-chip').evaluateAll((all) => all
        .toSorted((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((part) => part.textContent))).toEqual(names);
    await parts(['Verse', 'Chorus']);
    await byName(page, 'double the verse', 'double verse');
    await parts(['Verse', 'Verse', 'Chorus']);
    await byName(page, 'remove chorus', 'Remove section Chorus');
    await parts(['Verse', 'Verse']);
    await byName(page, 'undo');
    await byName(page, 'undo');
    await parts(['Verse', 'Chorus']);
    await byName(page, 'loop the chorus', 'loop chorus');
    await expect.poll(async () => [await clock(page, 'loop'), await clock(page, 'loop_from'), await clock(page, 'loop_to')]).toEqual(['1', '16', '32']);
});

test('an effect comes ready set under the name of its sound, and all is muted and heard again', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const node = (id: string) => page.evaluate((id) => {
        const found = (window as unknown as Core).__ojCore.session.patch.nodes.get(id);
        return found && [found.kind, ...[...found.sets].map(([port, value]) => `${port}=${value}`).sort()].join(' ');
    }, id);
    const card = (name: string) => page.locator('[data-canvas-node-root]').filter({ hasText: name });

    await byName(page, 'cut the lows', 'Low cut');
    await expect.poll(() => node('low-cut')).toBe('audio.filter cutoff=100 mode=1');
    await expect(card('Low cut')).toHaveCount(1);
    await byName(page, 'radio voice', 'Telephone');
    await expect.poll(() => node('telephone')).toBe('audio.filter cutoff=1400 mode=2 resonance=1');
    await expect(card('Telephone')).toHaveCount(1);
    await byName(page, 'remove telephone');
    await expect.poll(() => node('telephone')).toBeUndefined();

    const muted = () => page.evaluate(() => [...document.querySelectorAll('[data-canvas-node-root] [aria-pressed="true"][aria-label^="Unmute"], [data-canvas-node-root] [aria-label^="Unmute"]')].length > 0);
    await byName(page, 'mute everything');
    await expect.poll(muted).toBe(true);
    await byName(page, 'unmute everything', 'Unmute all');
    await expect.poll(muted).toBe(false);
});

test('on an emptied canvas an instrument and a keyboard are heard, whichever comes first', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const cards = page.locator('[data-canvas-node-root]');
    for (const order of [['synth', 'keyboard'], ['keyboard', 'synth']]) {
        await page.mouse.click(5, 450);
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Delete');
        await expect(cards).toHaveCount(0);
        for (const word of order) await byName(page, word, word === 'keyboard' ? 'Keys' : word);
        // The speaker came by itself.
        await expect(cards).toHaveCount(3);
        await keyboardOn(page);
        await page.keyboard.down('KeyZ');
        await expect.poll(() => loudness(page), order.join(', then ')).toBeGreaterThan(0.01);
        await page.keyboard.up('KeyZ');
        await page.keyboard.press('Escape');
    }
});

test('the sound under the keys and a kit change to others by name, in their place', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const kinds = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes].filter(([, { kind }]) => kind.startsWith('instrument.')).map(([id, { kind }]) => `${id} ${kind}`));
    await byName(page, 'bass');
    await expect.poll(kinds).toContain('bass instrument.bass');
    await byName(page, 'different bass', 'Replace Bass with Double bass');
    await expect.poll(kinds).toContain('bass instrument.double-bass');
    await byName(page, 'previous sound');
    await expect.poll(kinds).toContain('bass instrument.bass');
    await byName(page, 'undo');
    await expect.poll(kinds).toContain('bass instrument.double-bass');
    await byName(page, 'transpose the bass down 2', 'Bass 2 semitones down');
    await expect.poll(() => page.evaluate(() => (window as unknown as Core).__ojCore.session.patch.nodes.get('bass')?.sets.get('transpose'))).toBe('-2');
});
