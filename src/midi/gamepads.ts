/**
 * Game controllers as MIDI devices: a button is a pad, a stick bends or
 * sweeps, so all that is known of a device (`docs/devices.md`) holds for one.
 * A browser and the desktop's window say where a controller stands and never
 * that it moved, so it is asked often while one is plugged in.
 */

import type { Control, Device } from './devices';

/** How often a controller is asked, in milliseconds: often enough that a hand feels no step. */
const ASKED_EVERY_MS = 4;
/** How far a stick at rest may stand from its middle. */
const REST = 0.1;

/** Buttons of the standard layout and the notes they play: two hands of one scale, so that no two of them clash. */
const NOTES: ReadonlyArray<[button: number, label: string, note: number, x: number, y: number]> = [
    [14, '←', 60, 11, 25], [13, '↓', 62, 19, 33], [12, '↑', 64, 19, 17], [15, '→', 67, 27, 25],
    [2, 'X', 69, 65, 25], [0, 'A', 72, 73, 33], [3, 'Y', 74, 73, 17], [1, 'B', 76, 81, 25],
];
const SHOULDERS: ReadonlyArray<[button: number, label: string, note: number, x: number]> = [[4, 'L', 55, 14], [5, 'R', 57, 66]];
/** What sticks, triggers and the two in the middle send: controllers with no meaning of their own. */
const [LEFT_Y, RIGHT_X, RIGHT_Y, LEFT_TRIGGER, RIGHT_TRIGGER, SELECT, START] = [16, 17, 18, 19, 20, 21, 22];

const SUFFIX = ' (game pad)';

/** The controller with the layout nearly all have, as its card draws it. */
export const GAME_CONTROLLER: Device = {
    id: 'game-controller',
    name: 'Game controller',
    ports: ['\\(game pad\\)$'],
    height: 76,
    outline: 'M24 13C34 11 41 15 50 15S66 11 76 13C90 15 94 38 97 56C99 71 90 77 84 70L75 59C73 57 71 56 68 56H32C29 56 27 57 25 59L16 70C10 77 1 71 3 56C6 38 10 15 24 13Z',
    sticks: [['bend', String(LEFT_Y)], [String(RIGHT_X), String(RIGHT_Y)]],
    controls: [
        ['wheel', 'Left trigger', String(LEFT_TRIGGER), 14, 0, 20, 5.5],
        ['wheel', 'Right trigger', String(RIGHT_TRIGGER), 66, 0, 20, 5.5],
        ...SHOULDERS.map(([, label, note, x]): Control => ['pad', label, `n${note}`, x, 6, 20, 6.5]),
        ...NOTES.map(([, label, note, x, y]): Control => ['pad', label, `n${note}`, x, y, 8, 8]),
        ['button', 'Select', String(SELECT), 40, 22, 9, 6],
        ['button', 'Start', String(START), 51, 22, 9, 6],
        ['wheel', 'Bend', 'bend', 28, 42, 18, 6],
        ['wheel', 'Left stick', String(LEFT_Y), 34, 36, 6, 18],
        ['wheel', 'Right stick across', String(RIGHT_X), 54, 42, 18, 6],
        ['wheel', 'Right stick', String(RIGHT_Y), 60, 36, 6, 18],
    ],
};

/** What a controller is called as a port: its own name, however this browser writes it. */
export function portOf(pad: Pick<Gamepad, 'id' | 'mapping'>): string {
    const name = pad.id.replace(/^[0-9a-f]{1,4}-[0-9a-f]{1,4}-/i, '').replace(/\s*\(.*$/, '').replace(/\s+(extended|standard) gamepad$/i, '').replace(/:/g, ' ').trim() || 'Controller';
    // One with a layout of its own is learned by playing it, as any device nobody knows.
    return pad.mapping === 'standard' ? `${name}${SUFFIX}` : name;
}

const byte = (part: number) => Math.round(Math.min(1, Math.max(0, part)) * 127);
/** A stick from -1 to 1, still at its middle while no thumb is on it. */
const stick = (at = 0) => (Math.abs(at) < REST ? 0 : (at - Math.sign(at) * REST) / (1 - REST));
/** A stick as a controller says it, its middle at 64 of 0 to 127. */
const swept = (at: number) => Math.min(127, Math.max(0, 64 + Math.round(at * 64)));

/** What each control of a controller says now, as the message it would send: by the two bytes that name it. */
export function readPad({ mapping, buttons, axes }: Pick<Gamepad, 'mapping'> & { buttons: ReadonlyArray<Pick<GamepadButton, 'pressed' | 'value'>>; axes: readonly number[] }): Map<string, number[]> {
    const says = new Map<string, number[]>();
    const say = (key: string, bytes: number[]) => says.set(key, bytes);
    const cc = (number: number, value: number) => say(`cc${number}`, [0xb0, number, value]);
    const note = (button: number, key: number) => {
        const { pressed, value } = buttons[button] ?? { pressed: false, value: 0 };
        // Most buttons only say that they are down: that is a firm press, not the hardest one.
        const hard = value > 0 && value < 1 ? Math.max(1, byte(value)) : 100;
        say(`n${key}`, pressed ? [0x90, key, hard] : [0x80, key, 0]);
    };
    if (mapping !== 'standard') {
        for (const at of buttons.keys()) note(at, 48 + at);
        for (const [i, at] of axes.entries()) cc(RIGHT_X + i, swept(stick(at)));
        return says;
    }
    for (const [button, , key] of [...SHOULDERS, ...NOTES]) note(button, key);
    cc(LEFT_TRIGGER, byte(buttons[6]?.value ?? 0));
    cc(RIGHT_TRIGGER, byte(buttons[7]?.value ?? 0));
    cc(SELECT, buttons[8]?.pressed ? 127 : 0);
    cc(START, buttons[9]?.pressed ? 127 : 0);
    const bend = Math.min(16383, Math.round((stick(axes[0]) + 1) * 8192));
    say('bend', [0xe0, bend & 0x7f, bend >> 7]);
    // Up is less, as a screen counts.
    cc(LEFT_Y, swept(-stick(axes[1])));
    cc(RIGHT_X, swept(stick(axes[2])));
    cc(RIGHT_Y, swept(-stick(axes[3])));
    return says;
}

/** Follow the controllers of this computer. Returns the function that stops it. */
export function followGamepads(on: { came: (port: string) => void; went: (port: string) => void; heard: (port: string, bytes: number[]) => void }): () => void {
    if (!navigator.getGamepads) return () => {};
    /** What each one said last. One that is new is at rest: it says nothing until a hand is on it. */
    const said = new Map<number, { port: string; last: Map<string, string> }>();
    /** A pad says how hard once, as it goes down: what a finger does to it then is no new press. */
    const gist = (bytes: readonly number[]) => (bytes[0]! < 0xa0 ? String(bytes[0]) : bytes.join());
    let asking: ReturnType<typeof setInterval> | undefined;
    const ask = () => {
        for (const pad of navigator.getGamepads()) {
            const known = pad && said.get(pad.index);
            if (!pad || !known) continue;
            for (const [key, bytes] of readPad(pad)) {
                const now = gist(bytes);
                if (known.last.get(key) === now) continue;
                known.last.set(key, now);
                on.heard(known.port, bytes);
            }
        }
    };
    const came = ({ gamepad }: Pick<GamepadEvent, 'gamepad'>) => {
        if (said.has(gamepad.index)) return;
        const rest = readPad({ mapping: gamepad.mapping, buttons: gamepad.buttons.map(() => ({ pressed: false, value: 0 })), axes: gamepad.axes.map(() => 0) });
        const port = portOf(gamepad);
        said.set(gamepad.index, { port, last: new Map([...rest].map(([key, bytes]) => [key, gist(bytes)])) });
        on.came(port);
        asking ??= setInterval(ask, ASKED_EVERY_MS);
    };
    const went = ({ gamepad }: GamepadEvent) => {
        const known = said.get(gamepad.index);
        if (!known) return;
        said.delete(gamepad.index);
        on.went(known.port);
        if (!said.size) {
            clearInterval(asking);
            asking = undefined;
        }
    };
    window.addEventListener('gamepadconnected', came);
    window.addEventListener('gamepaddisconnected', went);
    for (const gamepad of navigator.getGamepads()) if (gamepad) came({ gamepad });
    return () => {
        window.removeEventListener('gamepadconnected', came);
        window.removeEventListener('gamepaddisconnected', went);
        clearInterval(asking);
    };
}
