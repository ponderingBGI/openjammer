import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bring } from './helpers/bringSong';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { askEngine, editsSaved, endPlaying, hideTimeline, loudness, touchPage } from './journeys/coreSupport';

/**
 * A song in the page's own engine (`audio.player`): its file is read in a
 * worker and never given to the engine that sounds, which plays it on the
 * transport's beat. It is there again after a reload.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** The loop of `core/examples/deck.oj`: 8 beats at 124 BPM, a FLAC file. */
const SONGS = join(import.meta.dirname, '..', 'core', 'examples', 'deck.oj.blobs');
const [HASH] = readdirSync(SONGS) as [string];

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }>; sendBlob(hash: string, bytes: Uint8Array): Promise<{ ok: boolean }> } } };
const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

/** What an output of a player says now. */
const said = async (page: Page, port: string, deck = 'deck') => Number((await askEngine(page, `watch ${deck}.${port}`)).find((line) => line.startsWith(`value ${deck}.${port} `))?.split(' ')[2]);

// A song is read, its tempo found and its bars waited for: longer than the usual half a minute on a busy machine.
test.describe.configure({ timeout: 60_000 });

test('a song plays on the transport\'s beat, and is there after a reload', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const kept = await page.evaluate(
        async ([hash, file]) => {
            const { session } = (window as unknown as Core).__ojCore;
            const lines = ['node clock ctl.transport bpm=128 autoplay=1', `node deck audio.player song=blob:${hash}:loop.flac repeat=1 start=1`, 'unwire out.audio', 'wire deck.audio -> out.audio'];
            const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
            return (await session.edit(lines)).ok && (await session.sendBlob(hash, bytes)).ok;
        },
        [HASH, readFileSync(join(SONGS, HASH)).toString('base64')] as const,
    );
    expect(kept).toBe(true);

    const plays = async () => {
        await touchPage(page);
        await expect.poll(() => said(page, 'length'), { timeout: 15_000 }).toBeCloseTo((8 * 60) / 124, 3);
        await askEngine(page, 'fire deck.press');
        await expect.poll(() => said(page, 'playing')).toBe(1);
        expect(await said(page, 'rate')).toBeCloseTo(128, 3);
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
        await askEngine(page, 'fire deck.press');
        await expect.poll(() => loudness(page)).toBeLessThan(0.0001);
    };
    await plays();
    const [found, hits, bands] = await askEngine(page, `wave ${HASH}`);
    expect(found).toMatch(new RegExp(`^wave ${HASH} frames=170710 rate=44100 channels=1 bpm=(124|123\\.999\\d*) first=0 sure=`));
    expect(hits).toMatch(/^hits \d+ \d+ /);
    expect(bands).toMatch(/^bands 0 /);

    await editsSaved(page);
    await page.reload();
    await expect(node(page, 'deck')).toBeVisible({ timeout: 30_000 });
    await plays();
});

/** Clicks, the first a fifth of a second in: a WAV file of 16 bits, `seconds` long. */
function clicks(seconds: number, bpm = 124): Buffer {
    const [rate, beat] = [22_050, 60 / bpm];
    const frames = Math.round(seconds * rate);
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    [16, 1 | (1 << 16), rate, rate * 2, 2 | (16 << 16)].forEach((value, i) => wav.writeUInt32LE(value, 16 + i * 4));
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    for (let n = 0; 0.2 + n * beat < seconds - 0.1; n++) {
        const [at, loud, tone] = [Math.round((0.2 + n * beat) * rate), n % 4 ? 0.5 : 0.95, n % 4 ? 180 : 90];
        for (let i = 0; i < 0.06 * rate; i++) wav.writeInt16LE(Math.round(32_000 * loud * Math.exp((-i / rate) * 40) * Math.cos((2 * Math.PI * tone * i) / rate)), 44 + 2 * (at + i));
    }
    return wav;
}

/** Let a file go on the canvas. */
const letGo = (page: Page, file: Buffer, name: string, x = 520) => page.evaluate(({ file, name, x }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.from(atob(file), (c) => c.charCodeAt(0))], name));
    for (const type of ['dragover', 'drop']) document.querySelector('.node-canvas')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: 330 }));
}, { file: file.toString('base64'), name, x });

test('Space plays a song let go in a fresh project, in its own tempo, and stops it', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await letGo(page, clicks(20), 'Long_Way_Home.wav');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    expect((await askEngine(page, 'transport')).join()).toMatch(/ playing .*bpm=(124|123\.99\d*|124\.00\d*) /);
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'ready');
    // And again, now that there is a timeline with an empty track.
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
});

test('Stop stops a song that was put into a group while it played, and Play begins it again', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await letGo(page, clicks(20), 'Long_Way_Home.wav');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page), { timeout: 15_000 }).toBeGreaterThan(0.01);
    await page.keyboard.press('ControlOrMeta+g');
    await expect(node(page, 'player')).toHaveCount(0);
    // A group is named as it is made: until that is done the keys write its name.
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => loudness(page), { timeout: 15_000 }).toBeGreaterThan(0.01);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await askEngine(page, 'transport')).join()).toContain(' paused ');
    await page.waitForTimeout(700);
    expect(await loudness(page)).toBeLessThan(0.0001);
    // At once, and not only on the next phrase, after 15 seconds.
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page), { timeout: 5000 }).toBeGreaterThan(0.01);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await askEngine(page, 'transport')).join()).toContain(' paused ');
    await expect.poll(() => loudness(page), { timeout: 5000 }).toBeLessThan(0.0001);
});

test('Play begins again those of two songs that Stop stopped, and not one that a hand stopped', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), [
        'node clock ctl.transport autoplay=0 bpm=124', 'node one audio.player start=1', 'node two audio.player start=1', 'node both audio.mix',
        'unwire out.audio', 'wire one.audio -> both.a', 'wire two.audio -> both.b', 'wire both.audio -> out.audio',
        'layout node clock place x=-900 y=-900', 'layout node both place x=-900 y=-500', 'layout node one place x=0 y=300', 'layout node two place x=400 y=300',
    ])).toBe(true);
    const press = (id: string) => node(page, id).locator('[data-player-press]').click();
    const playing = async () => [await said(page, 'playing', 'one'), await said(page, 'playing', 'two')];
    for (const id of ['one', 'two']) {
        await page.locator(`[data-core-song-input="${id}"]`).setInputFiles({ name: `${id}.wav`, mimeType: 'audio/wav', buffer: clicks(20) });
        await expect(node(page, id).locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    }
    await touchPage(page);
    await hideTimeline(page);
    await press('one');
    await expect.poll(playing, { timeout: 15_000 }).toEqual([1, 0]);
    await press('two');
    await expect.poll(playing, { timeout: 15_000 }).toEqual([1, 1]);
    await page.keyboard.press('Space');
    await expect.poll(playing).toEqual([0, 0]);
    await page.keyboard.press('Space');
    await expect.poll(playing, { timeout: 15_000 }).toEqual([1, 1]);
    await press('two');
    await expect.poll(playing).toEqual([1, 0]);
    await page.keyboard.press('Space');
    await expect.poll(playing).toEqual([0, 0]);
    await page.keyboard.press('Space');
    await expect.poll(playing, { timeout: 15_000 }).toEqual([1, 0]);
    await page.waitForTimeout(2500);
    expect(await playing()).toEqual([1, 0]);
});

test('a song that was played to goes into the timeline with what was played, and Play has both', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await letGo(page, clicks(20), 'Long_Way_Home.wav');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await keyboardOn(page);
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.down('z');
    await page.waitForTimeout(300);
    await page.keyboard.up('z');
    await page.waitForTimeout(1500);
    await page.keyboard.press('Space');

    // Played again, also at once, the notes and the song are in the timeline, and the Player is silent.
    const clips = async () => (await askEngine(page, 'song')).filter((line) => / clip /.test(line));
    await page.keyboard.press('Space');
    await expect.poll(async () => (await clips()).length, { timeout: 15_000 }).toBe(2);
    const song = (await clips()).find((line) => line.includes('audio'))!;
    // From the first click, which is a fifth of a second into the file, to its end: only the transport stopped it.
    const word = (name: string) => Number(new RegExp(` ${name}=(\\S+)`).exec(song)?.[1]);
    expect(word('at')).toBe(0);
    expect(Math.abs(word('start') / 22_050 - 0.2)).toBeLessThan(0.002);
    expect(Math.abs(word('len') / 960 - (19.8 * 124) / 60)).toBeLessThan(0.01);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    expect(await said(page, 'playing', 'player')).toBe(0);
});

test('a song that was played to comes back with Play when only what was played after it is kept, and after a Stop while it waited too', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await letGo(page, clicks(40), 'Long_Way_Home.wav');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await keyboardOn(page);
    const note = async () => {
        await page.keyboard.down('z');
        await page.waitForTimeout(300);
        await page.keyboard.up('z');
    };
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await page.waitForTimeout(1000);
    await note();
    await page.waitForTimeout(500);
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'ready');
    // A new phrase, struck while all stands: the lanes show it in place of the one played to the song.
    await page.waitForTimeout(3000);
    await note();
    await page.waitForTimeout(500);
    await endPlaying(page);
    await page.keyboard.press('Space');
    const clips = async () => (await askEngine(page, 'song')).filter((line) => / clip /.test(line));
    await expect.poll(async () => (await clips()).length, { timeout: 15_000 }).toBe(1);
    expect((await clips()).join()).not.toContain('audio');
    await expect.poll(() => said(page, 'playing', 'player'), { timeout: 5000 }).toBe(1);

    // From a place in the third bar it waits for its phrase, and Stop comes before that.
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'playing', 'player')).toBe(0);
    const seek = (beat: number) => askEngine(page, `transport seek ${beat}`);
    await seek(8);
    await page.waitForTimeout(500);
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'waiting', 'player')).toBe(1);
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'waiting', 'player')).toBe(0);
    await seek(0);
    await page.waitForTimeout(500);
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'playing', 'player'), { timeout: 5000 }).toBe(1);
});

test('a song that was only listened to stays out of the timeline when another is played to at the same bars', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const deck = (id: string) => node(page, id).locator('.song-deck');
    await letGo(page, clicks(20), 'Heard_Before.wav');
    await expect(deck('player')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await page.keyboard.press('Space');
    await expect(deck('player')).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await page.waitForTimeout(3500);
    await page.keyboard.press('Space');
    await expect(deck('player')).toHaveAttribute('data-player-state', 'ready');

    // The next one from the first bar again, and only now somebody plays.
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['del player']).then(({ ok }) => ok))).toBe(true);
    await letGo(page, clicks(24), 'Played_To.wav');
    const next = page.locator('.song-deck');
    await expect(next).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await keyboardOn(page);
    await page.keyboard.press('Space');
    await expect(next).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.down('z');
    await page.waitForTimeout(300);
    await page.keyboard.up('z');
    await page.waitForTimeout(1000);
    await page.keyboard.press('Space');
    await expect(next).toHaveAttribute('data-player-state', 'ready');
    await page.keyboard.press('Space');

    const songs = async () => (await askEngine(page, 'song')).filter((line) => / audio .*sound=/.test(line)).map((line) => /name="([^"]*)"/.exec(line)?.[1]);
    await expect.poll(songs, { timeout: 15_000 }).toEqual(['Played To']);
    // Both would have been put in one after the other.
    await page.waitForTimeout(1500);
    expect(await songs()).toEqual(['Played To']);
});

test('a song that was played to at another tempo is on the timeline too, and follows it', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await letGo(page, clicks(30), 'Long_Way_Home.wav');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await keyboardOn(page);
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    const clock = (await askEngine(page, 'patch')).map((line) => /node (\S+) ctl\.transport/.exec(line)?.[1]).find(Boolean)!;
    expect(await page.evaluate((line) => (window as unknown as Core).__ojCore.session.edit([line]).then(({ ok }) => ok), `set ${clock}.bpm 110`)).toBe(true);
    await expect.poll(async () => (await askEngine(page, 'transport')).join()).toContain('bpm=110 ');
    await page.waitForTimeout(1500);
    await page.keyboard.down('z');
    await page.waitForTimeout(300);
    await page.keyboard.up('z');
    await page.waitForTimeout(1500);
    await page.keyboard.press('Space');
    await expect(deck).toHaveAttribute('data-player-state', 'ready');

    await page.keyboard.press('Space');
    const lines = async (kind: string) => (await askEngine(page, 'song')).filter((line) => line.includes(` ${kind} `));
    await expect.poll(async () => (await lines('clip')).length, { timeout: 15_000 }).toBe(2);
    const song = (await lines('clip')).find((line) => line.includes('audio'))!;
    const word = (line: string, name: string) => Number(new RegExp(` ${name}=(\\S+)`).exec(line)?.[1] ?? 0);
    // One clip, beat on beat, although the tempo moved under it: 61.6 beats of it are left.
    expect(word((await lines('audio'))[0]!, 'bpm')).toBeCloseTo(124, 1);
    expect(Math.abs(((word(song, 'start') / 22_050 - 0.2) * 124) / 60 - word(song, 'at') / 960)).toBeLessThan(0.02);
    expect(Math.abs((word(song, 'at') + word(song, 'len')) / 960 - (29.8 * 124) / 60)).toBeLessThan(0.5);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    expect(await said(page, 'playing', 'player')).toBe(0);
});

test('two songs that were played to lie on the timeline as the Decks brought them in, each with its fade', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const ready = async (id: string) => expect(node(page, id).locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await letGo(page, clicks(60, 172), 'One.wav');
    await ready('player');
    await keyboardOn(page);
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'playing', 'player')).toBe(1);
    await letGo(page, clicks(60, 176), 'Two.wav', 900);
    await ready('player2');
    await bring(page, 'player2');
    await expect(node(page, 'decks')).toBeVisible();
    await expect.poll(() => said(page, 'coming', 'decks'), { timeout: 30_000 }).toBe(2);
    await page.keyboard.down('z');
    await expect.poll(() => said(page, 'front', 'decks'), { timeout: 30_000 }).toBe(2);
    await expect.poll(() => said(page, 'playing', 'player')).toBe(0);
    await page.keyboard.up('z');
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'playing', 'player2')).toBe(0);
    await page.keyboard.press('Space');

    const lines = async (kind: string) => (await askEngine(page, 'song')).filter((line) => line.includes(` ${kind} `));
    const clips = async () => (await lines('clip')).filter((line) => line.includes('audio'));
    await expect.poll(async () => (await clips()).length, { timeout: 15_000 }).toBe(2);
    const word = (line: string, name: string) => Number(new RegExp(` ${name}=(\\S+)`).exec(line)?.[1] ?? 0);
    const [first, second] = (await clips()).sort((a, b) => word(a, 'at') - word(b, 'at')) as [string, string];
    // The change is four bars long, and both are heard in it from its first beat to its last.
    expect([word(second, 'fade_in'), word(first, 'fade_out')]).toEqual([4 * 4 * 960, 4 * 4 * 960]);
    expect([word(first, 'fade_in'), word(second, 'fade_out')]).toEqual([0, 0]);
    expect(word(second, 'at') % (4 * 960)).toBe(0);
    expect(word(first, 'at') + word(first, 'len')).toBe(word(second, 'at') + word(second, 'fade_in'));
});

test('a dropped song begins the set in its own tempo, has its bars pulled right and goes round', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['node clock ctl.transport autoplay=0', 'layout node clock place x=-400 y=-300']).then(({ ok }) => ok))).toBe(true);
    await letGo(page, clicks(30), 'Long_Way_Home.wav');

    // Its bytes as they are, wired to the speaker, in with a phrase.
    const card = node(page, 'player');
    const deck = card.locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    // The card is called like its song, once.
    await expect(card.locator('.oj-node__title')).toHaveText('Long Way Home');
    await expect(deck.locator('.song-deck__name')).toHaveCount(0);
    const patch = async () => (await askEngine(page, 'patch')).join('\n');
    expect(await patch()).toMatch(/node player audio\.player song=blob:[0-9a-f]{64}:Long_Way_Home\.wav start=3/);
    // The wave is drawn.
    const inked = () => deck.locator('.song-deck__ahead canvas').evaluate((canvas) => {
        const { width, height } = canvas as HTMLCanvasElement;
        return (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height).data.filter((value, i) => i % 4 === 3 && value > 200).length;
    });
    await expect.poll(inked).toBeGreaterThan(1000);

    const press = card.locator('[data-player-press]');
    await press.click();
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    expect((await askEngine(page, 'transport')).join()).toMatch(/clock playing .*bpm=(124|123\.99\d*|124\.00\d*) /);
    // The song and the beat began together: its beats lie on the transport's.
    const hash = /blob:([0-9a-f]{64})/.exec(await patch())![1];
    const began = Number(/ first=([\d.]+)/.exec((await askEngine(page, `wave ${hash}`))[0]!)![1]);
    const off = await page.evaluate(async (began) => {
        const { session } = (window as unknown as { __ojCore: { session: { request(line: string): Promise<unknown>; values: Map<string, string> } } }).__ojCore;
        await session.request('watch clock.position');
        await new Promise((resolve) => setTimeout(resolve, 400));
        return ((Number(session.values.get('player.position')) - began) * 124) / 60 - Number(session.values.get('clock.position'));
    }, began);
    expect(Math.abs(off)).toBeLessThan(0.1);
    await press.click();
    await expect(deck).toHaveAttribute('data-player-state', 'ready');
    await expect.poll(() => loudness(page)).toBeLessThan(0.0001);

    // The next bar line, pulled 15 pixels to the right where nothing sounds, takes the grid along; one undo puts it back.
    const pull = async (from: number, by: number) => {
        const box = (await deck.locator('.song-deck__ahead').boundingBox())!;
        const zoom = box.width / 276;
        await page.mouse.move(box.x + from * zoom, box.y + 20 * zoom);
        await page.mouse.down();
        await page.mouse.move(box.x + (from + by / 2) * zoom, box.y + 20 * zoom);
        await page.mouse.move(box.x + (from + by) * zoom, box.y + 20 * zoom);
        await page.mouse.up();
    };
    const first = async () => Number(/ first=([\d.]+)/.exec(await patch())?.[1] ?? NaN);
    const barAt = 75 * ((4 * 60) / 124);
    await pull(barAt, 15);
    await expect.poll(first).toBeCloseTo(began + 0.2, 1);
    await page.keyboard.press('Control+z');
    await expect.poll(first).toBeNaN();

    // A loop of four beats goes round.
    await openCard(page, 'player');
    await card.getByRole('button', { name: 'player: loop 4' }).click();
    await press.click();
    await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 20_000 });
    await page.waitForTimeout(3000);
    expect(await said(page, 'position', 'player')).toBeLessThan(began + (4 * 60) / 124 + 0.05);
    await press.click();

    await editsSaved(page);
    await page.reload();
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect(card.locator('.oj-node__title')).toHaveText('Long Way Home');
    await expect.poll(inked).toBeGreaterThan(1000);
    expect(await patch()).toMatch(/loop=4/);
});
