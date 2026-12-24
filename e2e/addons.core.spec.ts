import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { writeWav } from '../src/core/coreSamples';
import { midiBytes, track } from '../src/song/__tests__/midiBytes';
import { keyboardOn } from './helpers/keyboardOn';
import { activateCore, loudness, needsPageCore } from './journeys/coreSupport';

/**
 * Add-ons in a page: a dropped file brings its add-on, and the timeline goes and
 * comes back with its key. The engine's side is `core/oj/tests/addons.rs`.
 */
needsPageCore();

const BYTES = 'core/examples/soundfont.oj.blobs';
const piano = readFileSync(`${BYTES}/${readdirSync(BYTES)[0]}`).toString('base64');

/** The page's own connection to its engine (`coreGraph.ts`). */
type Core = { session: { status: string; patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> }; layout: { nodes: Map<string, { sets: Map<string, string> }> }; request(line: string): Promise<unknown>; edit(lines: string[]): Promise<unknown> } };
declare global {
    interface Window { __ojCore?: Core }
}

/** How many nodes the project has, as the engine says it. */
const nodes = (page: Page) => page.evaluate(() => window.__ojCore!.session.patch.nodes.size);

/** Ask the engine something, as a terminal or an agent would. */
const tell = (page: Page, line: string) => page.evaluate(async (said) => { await window.__ojCore!.session.request(said); }, line);

/** Let a file go at a point of the canvas, or in the middle of what `on` finds. */
const drop = (page: Page, name: string, at: { x: number; y: number }, bytes = piano, on = '.node-canvas') => dropAll(page, { [name]: bytes }, at, on);

/** Let several go together, by name. */
async function dropAll(page: Page, files: Record<string, string>, at: { x: number; y: number }, on = '.node-canvas') {
    await page.evaluate(({ files, at, on }) => {
        const dataTransfer = new DataTransfer();
        for (const [name, bytes] of Object.entries(files)) dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name));
        const target = document.querySelector(on)!;
        for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: at.x, clientY: at.y }));
    }, { files, at, on });
}

test('a dropped file brings its add-on without a question, and never lands on a card', async ({ page }) => {
    await activateCore(page);
    const before = await nodes(page);
    await tell(page, 'addon remove soundfonts');
    await drop(page, 'piano.sf2', { x: 420, y: 200 });
    await expect.poll(() => nodes(page)).toBe(before + 1);
    await drop(page, 'piano.sf2', { x: 440, y: 220 });
    await expect.poll(() => nodes(page)).toBe(before + 2);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    const pianos = page.locator('[data-canvas-node-root^="soundfont"] .oj-node');
    await expect(pianos).toHaveCount(2);
    await expect.poll(async () => {
        const [a, b] = [(await pianos.nth(0).boundingBox())!, (await pianos.nth(1).boundingBox())!];
        return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    }).toBe(true);
});

test('a dropped patch brings all it needs and lands wired, and one undo takes it back', async ({ page }) => {
    await activateCore(page);
    const ask = page.locator('.addon-ask');
    const before = await nodes(page);
    await drop(page, 'wobble.oj', { x: 300, y: 120 }, readFileSync('core/examples/wobble.oj').toString('base64'));
    await expect(ask).toHaveCount(0);
    await expect.poll(() => nodes(page)).toBe(before + 5);
    const cutoff = () => page.evaluate(() => {
        const { nodes, wires } = window.__ojCore!.session.patch;
        const kindOf = (ref?: string) => nodes.get(ref?.split('.')[0] ?? '')?.kind;
        return [...wires].filter(([to]) => kindOf(to) === 'audio.lowpass').map(([to, from]) => `${kindOf(from)} -> ${to.split('.')[1]}`).sort();
    });
    await expect.poll(cutoff).toEqual(['audio.saw -> audio', 'ctl.scale -> cutoff']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => nodes(page)).toBe(before);
});

test('a file nothing opens says so and makes nothing', async ({ page }) => {
    await activateCore(page);
    const before = await nodes(page);
    await drop(page, 'scene.blend', { x: 420, y: 200 });
    await expect(page.locator('.addon-ask')).toHaveText('Nothing opens .blend yet');
    await expect.poll(() => nodes(page)).toBe(before);
});

test('the timeline taken out leaves with its key, also after a reload, and comes back up', async ({ page }) => {
    await activateCore(page);
    const edge = page.locator('.oj-dock-edge');
    await expect(edge).toHaveCount(1);
    await tell(page, 'addon remove timeline');
    await expect(edge).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(edge).toHaveCount(0);
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.__ojCore?.session.status)).toBe('live');
    await expect(edge).toHaveCount(0);
    await tell(page, 'addon add timeline');
    await expect(edge).toHaveCount(1);
});

test('a right-click finds a node by its name and brings its add-on, and on a chosen cable it goes in between', async ({ page }) => {
    await activateCore(page);
    const wiring = () => page.evaluate(() => {
        const { nodes, wires } = window.__ojCore!.session.patch;
        const reverb = [...nodes].find(([, node]) => node.kind === 'audio.reverb')?.[0];
        return { reverb, fed: [...wires.keys()].some((to) => to.startsWith(`${reverb}.`)), feeds: [...wires.values()].some((from) => from.startsWith(`${reverb}.`)) };
    });
    const before = await nodes(page);
    const canvas = page.locator('.node-canvas');
    const words = page.locator('.ask-field__words textarea');

    await canvas.click({ button: 'right', position: { x: 120, y: 120 } });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await words.fill('reverb');
    await words.press('Enter');
    await expect.poll(wiring).toEqual({ reverb: expect.any(String), fed: false, feeds: false });
    await page.keyboard.press('Control+z');
    await expect.poll(() => nodes(page)).toBe(before);

    await page.evaluate(async () => { await window.__ojCore!.session.edit(['node hum audio.sine', 'node end audio.out', 'wire hum.audio -> end.audio']); });
    const cable = page.locator('.oj-cable-group:has(.oj-cable--audio) .oj-cable__hit').last();
    await expect(cable).toBeAttached();
    await cable.dispatchEvent('click');
    await page.keyboard.press('Control+k');
    await words.fill('reverb');
    await words.press('Enter');
    await expect.poll(wiring).toEqual({ reverb: expect.any(String), fed: true, feeds: true });

    // The cards it joins made room, and undo puts them back.
    const card = async (id: string) => (await page.locator(`[data-canvas-node-root="${id}"] .oj-node`).first().boundingBox())!;
    const reverb = (await wiring()).reverb!;
    await expect.poll(async () => {
        const [from, on, to] = [await card('hum'), await card(reverb), await card('end')];
        return from.x + from.width < on.x && on.x + on.width < to.x;
    }).toBe(true);
    const places = () => page.evaluate(() => ['hum', 'end'].map((id) => [...window.__ojCore!.session.layout.nodes.get(id)?.sets ?? []].filter(([key]) => key === 'x' || key === 'y')));
    const roomy = await places();
    await page.keyboard.press('Control+z');
    await expect.poll(wiring).toEqual({ reverb: undefined, fed: false, feeds: false });
    expect(await places()).not.toEqual(roomy);
});

test('a MIDI file goes into the song: onto the instrument it is let go on, else on tracks of its own', async ({ page }) => {
    await activateCore(page);
    const bass = track([0, 0xc0, 33], [0, 0x90, 36, 100], [96, 0x80, 36, 0]);
    const drums = track([0, 0x99, 38, 90], [24, 0x89, 38, 0]);
    const midi = (...parts: number[][]) => Buffer.from(midiBytes(parts)).toString('base64');
    const clips = page.locator('.arrangement-clip');
    await page.evaluate(async () => { await window.__ojCore!.session.edit(['node hands keys.in', 'node tune audio.poly', 'wire hands.notes -> tune.notes']); });
    const card = '[data-canvas-node-root="tune"]';
    await expect(page.locator(card)).toBeVisible();

    // The synth plays it: a track for it, and no other instrument.
    await drop(page, 'riff.mid', { x: 420, y: 200 }, midi(bass), card);
    await expect(clips).toHaveCount(1);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    expect(await page.evaluate(() => [...window.__ojCore!.session.patch.nodes.values()].filter(({ kind }) => kind.startsWith('instrument.')).length)).toBe(0);

    // Two parts bring an instrument each; without the timeline they bring it.
    await tell(page, 'addon remove timeline');
    await expect(page.locator('.oj-dock-edge')).toHaveCount(0);
    await drop(page, 'song.mid', { x: 420, y: 60 }, midi(bass, drums));
    await expect(clips).toHaveCount(3);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => [...window.__ojCore!.session.patch.nodes.values()].map(({ kind }) => kind).filter((kind) => kind.startsWith('instrument.')).sort())).toEqual(['instrument.bass', 'instrument.drums']);

    // One step back takes the whole file out again.
    await page.keyboard.press('Control+z');
    await expect(clips).toHaveCount(1);
});

test('a project of another program opens as the song, at its tempo, and one undo takes it back', async ({ page }) => {
    await activateCore(page);
    const tone = writeWav([Float32Array.from({ length: 48_000 }, (_, n) => Math.sin(n / 20) / 2)], 48_000);
    const project = Buffer.from(zipSync({
        'project.xml': strToU8(`<Project version="1.0"><Application name="Other" version="5"/><Transport><Tempo unit="bpm" value="149"/></Transport>
            <Structure><Track id="g" name="Band" contentType="tracks"><Channel id="gc" role="submix"/>
                <Track id="b" name="Bass" color="#a2eabf"><Channel id="bc" role="regular"/></Track>
                <Track id="t" name="Tone"><Channel id="tc" role="regular"/></Track></Track></Structure>
            <Arrangement><Lanes timeUnit="beats">
                <Lanes track="b"><Clips><Clip time="0" duration="4" playStart="0"><Notes><Note time="0" duration="4" channel="0" key="41" vel="0.8"/></Notes></Clip></Clips></Lanes>
                <Lanes track="t"><Clips><Clip time="4" duration="1" contentTimeUnit="seconds" playStart="0"><Audio duration="1" sampleRate="48000" channels="1"><File path="audio/tone.wav"/></Audio></Clip></Clips></Lanes>
            </Lanes></Arrangement></Project>`),
        'audio/tone.wav': tone,
    })).toString('base64');
    await drop(page, 'Song.dawproject', { x: 420, y: 200 }, project);
    await expect(page.locator('.arrangement-clip')).toHaveCount(2);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    await expect(page.locator('.oj-transport__tempo')).toContainText('149');
    const kinds = () => page.evaluate(() => [...window.__ojCore!.session.patch.nodes.values()].map(({ kind }) => kind));
    await expect.poll(kinds).toContain('instrument.bass');
    await page.keyboard.press('Control+z');
    await expect(page.locator('.arrangement-clip')).toHaveCount(0);
    // The speaker stays, as after any first sound.
    await expect.poll(kinds).toEqual(['audio.out']);
});

test('a zip of an Ableton Live project opens as the song, a group in a group too', async ({ page }) => {
    await activateCore(page);
    const tone = writeWav([Float32Array.from({ length: 96_000 }, (_, n) => Math.sin(n / 20) / 2)], 48_000);
    const track = (kind: string, id: number, name: string, into: number, clip = '') => `<${kind}Track Id="${id}"><Name><EffectiveName Value="${name}"/></Name><Color Value="${id}"/><TrackGroupId Value="${into}"/>
        <DeviceChain><Mixer><Volume><Manual Value="0.5"/></Volume></Mixer><MainSequencer><Sample><ArrangerAutomation><Events>${clip}</Events></ArrangerAutomation></Sample></MainSequencer></DeviceChain></${kind}Track>`;
    const sound = `<AudioClip Time="0"><CurrentStart Value="0"/><CurrentEnd Value="4"/><Loop><LoopStart Value="0"/><LoopEnd Value="4"/><StartRelative Value="0"/><LoopOn Value="false"/></Loop>
        <SampleRef><FileRef><RelativePath Value="Samples/tone.wav"/></FileRef><DefaultDuration Value="96000"/><DefaultSampleRate Value="48000"/></SampleRef>
        <IsWarped Value="true"/><WarpMarkers><WarpMarker SecTime="0" BeatTime="0"/><WarpMarker SecTime="2" BeatTime="4"/></WarpMarkers></AudioClip>`;
    const set = `<Ableton><LiveSet><Tracks>${track('Group', 1, 'All', -1)}${track('Group', 2, 'Low', 1)}${track('Audio', 3, 'Tone', 2, sound)}</Tracks>
        <MainTrack><DeviceChain><Mixer><Tempo><Manual Value="133"/></Tempo><TimeSignature><Manual Value="201"/></TimeSignature></Mixer></DeviceChain></MainTrack></LiveSet></Ableton>`;
    const zip = Buffer.from(zipSync({ 'Song Project/Song.als': gzipSync(strToU8(set)), 'Song Project/Samples/tone.wav': tone })).toString('base64');
    await drop(page, 'Song Project.zip', { x: 420, y: 200 }, zip);
    await expect(page.locator('.arrangement-clip')).toHaveCount(1);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    await expect(page.locator('.oj-transport__tempo')).toContainText('133');
    // Each goes through the one it is in, and the outer one to the speaker.
    await expect.poll(() => page.evaluate(() => [...window.__ojCore!.session.patch.wires.keys()].filter((to) => /^track-\d+\.sound$/.test(to)).length)).toBeGreaterThanOrEqual(2);
});

test('a WebP is a picture like any other, and one the browser cannot read says so', async ({ page }) => {
    await activateCore(page);
    const webp = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [64, 40];
        const draw = canvas.getContext('2d')!;
        draw.fillStyle = 'red';
        draw.fillRect(0, 0, 64, 40);
        return canvas.toDataURL('image/webp').split(',')[1]!;
    });
    await drop(page, 'poster.webp', { x: 420, y: 200 }, webp);
    // The engine read it: its card shows a picture of that shape.
    await expect(page.locator('.core-photo-card canvas')).toBeVisible();
    await expect(page.locator('.core-photo-card__frame')).toHaveAttribute('style', /1\.6/);

    const before = await nodes(page);
    await drop(page, 'IMG_1.HEIC', { x: 760, y: 200 }, Buffer.from('not a picture').toString('base64'));
    await expect(page.locator('.addon-ask')).toContainText('save it as a PNG or JPEG');
    expect(await nodes(page)).toBe(before);
});

test('a picture let go on a card that plays a sound is a picture beside it, and the sound stays', async ({ page }) => {
    await activateCore(page);
    await drop(page, 'gong.wav', { x: 420, y: 200 }, hit(7, 220, 0));
    const slot = page.locator('.core-sample .sampler-slot');
    await expect(slot).toHaveAttribute('data-sample-state', 'loaded');
    const before = await nodes(page);
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await drop(page, 'poster.png', { x: 440, y: 260 }, pixel, '.core-sample .sampler-slot');
    await expect(page.locator('[data-photo-card]')).toHaveAttribute('data-photo-state', 'done');
    expect(await nodes(page)).toBe(before + 1);
    await expect(slot).toHaveAttribute('data-sample-state', 'loaded');
    await expect(page.locator('.core-sample__problem')).toHaveCount(0);
});

/** A sound of `seconds` that dies away, from a tone and noise. */
const hit = (seconds: number, hz: number, noise: number) =>
    Buffer.from(writeWav([Float32Array.from({ length: seconds * 24_000 }, (_, i) => Math.exp((-6 * i) / (seconds * 24_000)) * ((1 - noise) * Math.sin((2 * Math.PI * hz * i) / 24_000) + noise * Math.sin(i * i * 12.9898)))], 24_000)).toString('base64');

test('short sounds dropped together are pads to hit, and the letters of the computer hit them too', async ({ page }) => {
    await activateCore(page);
    await page.evaluate(async () => { await window.__ojCore!.session.edit(['node hands keys.in', 'node tune audio.poly', 'wire hands.notes -> tune.notes', 'node out audio.out', 'wire tune.audio -> out.audio']); });
    await dropAll(page, { 'hat.wav': hit(0.15, 6000, 0.9), 'snare.wav': hit(0.35, 190, 0.6), 'kick.wav': hit(0.6, 55, 0.02), 'clap.wav': hit(0.3, 900, 0.8), 'bell.wav': hit(3, 880, 0) }, { x: 800, y: 160 });
    const pads = page.locator('[data-pad]');
    await expect(pads).toHaveCount(5);
    expect(await pads.evaluateAll((all) => all.map((pad) => pad.getAttribute('aria-label')))).toEqual(['kick', 'snare', 'clap', 'hat', 'bell']);
    const played = () => page.evaluate(() => [...window.__ojCore!.session.patch.wires].filter(([, from]) => from === 'hands.notes').map(([to]) => to));
    await expect.poll(played).toEqual(['sampler.notes']);

    // Hit, it sounds, is lit and rings on after the hand is gone.
    const card = page.locator('[data-canvas-node-root="sampler"]');
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card.boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [200] }).toBe(true);
    const lit = () => pads.nth(4).evaluate((pad) => Number(getComputedStyle(pad).getPropertyValue('--lit')));
    const box = (await pads.nth(4).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    expect(await lit()).toBeGreaterThan(0.2);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await expect.poll(lit, { timeout: 8000 }).toBe(0);

    // A sound let go on a pad takes its place.
    await drop(page, 'gong.wav', { x: box.x + box.width / 2, y: box.y + box.height / 2 }, hit(1, 220, 0), '.pads');
    await expect(pads.nth(4)).toHaveAttribute('aria-label', 'gong');
    await expect(pads).toHaveCount(5);
    // It is chosen, so with the keyboard on each pad shows its letter, and that hits it.
    await expect(card.locator('.oj-node')).toHaveClass(/selected/);
    await keyboardOn(page);
    await expect(pads.locator('.key-letter')).toHaveText(['Z', 'X', 'C', 'V', 'B']);
    await page.keyboard.press('b');
    await expect.poll(lit).toBeGreaterThan(0.1);
    await page.keyboard.press('Escape');

    // One more is a pad of its own.
    await card.locator('.core-sampler__add + input, .core-sampler__zones input[data-core-blob-input$="zone6"]').first().setInputFiles({ name: 'cowbell.wav', mimeType: 'audio/wav', buffer: Buffer.from(hit(0.2, 560, 0.1), 'base64') });
    await expect(pads).toHaveCount(6);
    await expect(pads.nth(5)).toHaveAttribute('aria-label', 'cowbell');

    // Several let go on the card fill it, and what finds no room is a card of its own.
    const more = { 'tom.wav': hit(0.3, 110, 0.05), 'rim.wav': hit(0.1, 1700, 0.4), 'zap.wav': hit(0.2, 3000, 0) };
    await dropAll(page, more, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, '.pads');
    await expect(pads).toHaveCount(8);
    expect(await page.evaluate(() => [...window.__ojCore!.session.patch.nodes.values()].filter(({ kind }) => kind === 'audio.sample').length)).toBe(1);
});
