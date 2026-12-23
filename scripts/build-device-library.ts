/**
 * Writes `src/midi/library.json`, the devices OpenJammer knows by sight, from
 * the controller profiles of open-audiovisual (MIT; the ones it imported from
 * QLC+ are Apache-2.0, see public/licenses/device-library.txt).
 *
 *     git clone https://github.com/frank890417/open-audiovisual <folder>
 *     bun scripts/build-device-library.ts <folder>
 *
 * A control becomes `[type, label, source, x, y, w, h]`: the source is what an
 * entry of a `midi.in`'s `map` says after its `=` (`74`, `n36@10`, `74r2`), so
 * the page and the engine speak of a control in the same words. Places are in
 * hundredths of the device's width. A profile nobody drew (`face.auto`) keeps
 * its controls without places: its card shows the ones a hand has touched.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Control, ControlType, Device } from '../src/midi/devices';
import { MINILAB_3 } from '../src/midi/minilab3';

interface OldControl {
    id: string; type: string; label?: string; msg: string;
    ch?: number; cc?: number; note?: number; from?: number; to?: number; relative?: string | false;
}
interface OldSection { x?: number; y?: number; w?: number; h?: number; cols: number; rows: number; flow?: string; label?: string; controls?: string[] }
interface OldProfile {
    id: string; name: string; channel?: number;
    match?: { ports?: string[]; prefer?: string[]; avoid?: string[] };
    face: { w: number; h: number; auto?: boolean; deco?: Array<{ type: string; x: number; y: number; w: number; h: number }> };
    sections: OldSection[]; controls: OldControl[];
}

const STEPS: Readonly<Record<string, string>> = { twos: 'r1', offset64: 'r2', signbit: 'r3' };
const TYPES: Readonly<Record<string, ControlType>> = {
    knob: 'knob', encoder: 'knob', fader: 'fader', pad: 'pad', button: 'button', keys: 'keys', wheel: 'wheel', strip: 'wheel',
};
const round = (n: number) => Math.round(n * 10) / 10;

/** What a control sends, as a map entry says it, without its channel. */
function sourceOf(control: OldControl): string | null {
    if (control.type === 'keys') return `keys${control.from}-${control.to}`;
    if (control.msg === 'pitchbend') return 'bend';
    if (control.msg === 'cc' && control.cc !== undefined) return `${control.cc}`;
    // A fader that sends a note says it is touched, not where it is.
    if (control.msg === 'note' && control.note !== undefined && control.type !== 'fader') return `n${control.note}`;
    return null;
}

function convert(old: OldProfile): Device | null {
    if (!old.match?.ports?.length) return null;
    const drawn = !old.face.auto;
    const places = new Map<string, [number, number, number, number]>();
    for (const section of old.sections) {
        const [w, h] = [(section.w ?? 0) / section.cols, (section.h ?? 0) / section.rows];
        for (const [i, id] of (section.controls ?? []).entries()) {
            const down = section.flow === 'column';
            const col = down ? Math.floor(i / section.rows) : i % section.cols;
            const row = down ? i % section.rows : Math.floor(i / section.cols);
            places.set(id, [round((section.x ?? 0) + col * w), round((section.y ?? 0) + row * h), round(w), round(h)]);
        }
    }
    const sent = old.controls.flatMap((control) => {
        const source = sourceOf(control);
        return source && (!drawn || places.has(control.id)) ? [{ control, source, channel: control.ch ?? old.channel }] : [];
    });
    const keys = sent.some(({ control }) => control.type === 'keys');
    const controls: Control[] = [];
    const taken = new Set<string>();
    for (const { control, source, channel } of sent) {
        // A channel is said only where the number alone would not tell the control: a player may change it on the device.
        const shared = sent.some((other) => other.source === source && other.channel !== channel) || (keys && source.startsWith('n'));
        const full = source + (channel && shared ? `@${channel}` : '') + (control.relative ? STEPS[control.relative] ?? '' : '');
        // The same number twice is one control the unit has twice, in another layer.
        if (taken.has(full)) continue;
        taken.add(full);
        const label = (control.label ?? '').trim();
        const place = drawn ? places.get(control.id)! : [];
        controls.push([TYPES[control.type]!, label, full, ...place] as Control);
    }
    const screen = old.face.deco?.find((d) => d.type === 'screen');
    const { ports, prefer = [], avoid = [] } = old.match;
    return {
        id: old.id, name: old.name, ports, ...(prefer.length ? { prefer } : {}), ...(avoid.length ? { avoid } : {}),
        ...(drawn ? { height: round(old.face.h) } : {}), ...(drawn && screen ? { screen: [screen.x, screen.y, screen.w, screen.h].map(round) as [number, number, number, number] } : {}),
        controls,
    };
}

/** Devices drawn here by hand (`src/midi`): theirs is the better one. */
const OWN = new Set([MINILAB_3.id]);

const from = process.argv[2];
if (!from) throw new Error('say where open-audiovisual is: bun scripts/build-device-library.ts <folder>');
const folder = join(from, 'packages/midi/profiles');
const files = [folder, join(folder, 'imported')].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => join(dir, f)));
const devices = files.map((f) => convert(JSON.parse(readFileSync(f, 'utf8')) as OldProfile)).filter((d): d is Device => d !== null && !OWN.has(d.id));
writeFileSync('src/midi/library.json', `[\n${devices.map((d) => JSON.stringify(d)).join(',\n')}\n]\n`);
console.log(`${devices.length} devices, ${devices.reduce((n, d) => n + d.controls.length, 0)} controls`);
