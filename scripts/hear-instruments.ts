/**
 * Renders a short phrase of every instrument the app ships, for the search to
 * play when somebody looks at one: `public/heard/<kind>.ogg`. The engine makes
 * them, so they sound as the instrument does. Run it again when an instrument
 * changes: `bun scripts/hear-instruments.ts [kind…]`. It needs an engine
 * (`OJ`, else core/target/release/oj) and ffmpeg.
 */

import { $ } from 'bun';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRUM_KITS, RECORDED, type Recorded } from '../src/core/recorded';
import { triedKey } from '../src/core/triedKey';

const ROOT = join(import.meta.dir, '..');
const OUT = join(ROOT, 'public/heard');
const OJ = process.env.OJ ?? join(ROOT, 'core/target/release/oj');
/** In seconds; the end of it fades. */
const LONG = 2.2;
const FADE = 0.45;
/** As loud as a quiet song: it is heard beside nothing else. */
const LUFS = -20;

const R = -1;
/** What it plays, in eight steps, and how many of them go into a second. */
function phraseOf({ kind, sets, dies }: Recorded): { steps: readonly number[]; rate: number } {
    if (DRUM_KITS.has(kind)) return { steps: [36, 42, 38, 42, 36, 36, 38, 42], rate: 6 };
    const from = triedKey({ kind, name: '', sets });
    // What rings is let ring; what is held sings two notes.
    return dies ? { steps: [0, 7, 12, 16, R, R, R, R].map((up) => (up === R ? R : from + up)), rate: 5 } : { steps: [from, from + 7, from + 12, from + 12, R, R, R, R], rate: 1.9 };
}

const patchOf = (one: Recorded): string => {
    const { steps, rate } = phraseOf(one);
    return `node beat ctl.pulse rate=${rate}
node steps note.steps ${steps.map((key, n) => `s${n + 1}=${key}`).join(' ')} velocity=0.75
node it ${one.kind} ${Object.entries(one.sets).map(([port, value]) => `${port}=${value}`).join(' ')}
node out audio.out
wire beat.tick -> steps.step
wire steps.notes -> it.notes
wire it.audio -> out.audio
`;
};

const asked = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), 'oj-heard-'));
mkdirSync(OUT, { recursive: true });
try {
    for (const one of RECORDED) {
        if (asked.length && !asked.includes(one.kind)) continue;
        const [patch, wav] = [join(work, 'it.oj'), join(work, 'it.wav')];
        writeFileSync(patch, patchOf(one));
        await $`${OJ} render ${patch} --seconds ${LONG} --out ${wav}`.quiet();
        const { stderr } = await $`ffmpeg -hide_banner -i ${wav} -af ebur128=peak=sample -f null -`.quiet();
        const said = stderr.toString().split('Summary:')[1] ?? '';
        const [loud, peak] = [/I:\s+(-?[\d.]+)/, /Peak:\s+(-?[\d.]+)/].map((what) => Number(what.exec(said)?.[1]));
        if (!Number.isFinite(loud) || !Number.isFinite(peak) || loud! < -60) throw new Error(`${one.kind} is silent`);
        const gain = Math.min(LUFS - loud!, -2 - peak!);
        await $`ffmpeg -hide_banner -y -i ${wav} -af ${`volume=${gain.toFixed(1)}dB,afade=t=out:st=${LONG - FADE}:d=${FADE}`} -map_metadata -1 -c:a libvorbis -q:a 3 ${join(OUT, `${one.kind}.ogg`)}`.quiet();
        console.log(`${one.kind.padEnd(28)} ${loud} LUFS, ${gain.toFixed(1)} dB`);
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
