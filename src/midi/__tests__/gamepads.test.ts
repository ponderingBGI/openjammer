import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlFor, deviceOf, keptName, nameMatches, readMessage } from '../devices';
import { followGamepads, GAME_CONTROLLER, portOf, readPad } from '../gamepads';
import { takeDials } from '../../core/deviceEdits';
import kinds from '../../core/__tests__/fixtures/kinds.json';
import { docFromLines, type Kind } from '../../core/protocol';

const pad = (down: Record<number, number> = {}, axes = [0, 0, 0, 0], id = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', mapping = 'standard') =>
    ({ index: 0, id, mapping, axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: (down[i] ?? 0) > 0, touched: false, value: down[i] ?? 0 })) }) as unknown as Gamepad;

describe('a game controller', () => {
    it('is one device, however a browser writes its name', () => {
        const names = ['DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', '054c-0ce6-DualSense Wireless Controller', 'DualSense Wireless Controller Extended Gamepad'];
        expect(new Set(names.map((id) => portOf({ id, mapping: 'standard' })))).toEqual(new Set(['DualSense Wireless Controller (game pad)']));
        const port = portOf(pad());
        expect(deviceOf([GAME_CONTROLLER], port)).toBe(GAME_CONTROLLER);
        expect(nameMatches(keptName(port), port)).toBe(true);
        expect(deviceOf([GAME_CONTROLLER], portOf({ id: 'Old Joystick', mapping: '' }))).toBeUndefined();
    });

    it('sends for every control what its card draws, and nothing else', () => {
        const heard = [...readPad(pad()).values()].map((bytes) => controlFor(GAME_CONTROLLER.controls, readMessage(bytes)!));
        expect(heard.sort((a, b) => a - b)).toEqual(GAME_CONTROLLER.controls.map((_, i) => i));
    });

    it('is still while no thumb is on a stick, and bends from end to end', () => {
        expect(readPad(pad({}, [0.05, -0.05, 0.03, 0])).get('bend')).toEqual([0xe0, 0, 64]);
        expect(readPad(pad({}, [1, -1, -1, -1])).get('bend')).toEqual([0xe0, 127, 127]);
        expect(readPad(pad({}, [-1, -1, -1, 1])).get('bend')).toEqual([0xe0, 0, 0]);
        expect([16, 17, 18].map((cc) => readPad(pad({}, [0, -1, -1, 1])).get(`cc${cc}`)![2])).toEqual([127, 0, 0]);
    });

    it('takes no dial by itself: a stick let go would pull it to its middle', () => {
        const model = { kinds: new Map((kinds as unknown as Kind[]).map((kind) => [kind.id, kind])), patch: docFromLines(['node m midi.in', 'node synth audio.poly', 'wire m.notes -> synth.notes']), layout: docFromLines([]) };
        expect(takeDials(model, 'm', GAME_CONTROLLER)).toEqual([]);
    });
});

describe('following the controllers', () => {
    let now: Gamepad | null = null;
    beforeEach(() => {
        vi.useFakeTimers();
        Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [now] });
    });
    afterEach(() => {
        vi.useRealTimers();
        delete (navigator as { getGamepads?: unknown }).getGamepads;
    });
    const tell = (type: string) => window.dispatchEvent(Object.assign(new Event(type), { gamepad: now ?? pad() }));

    it('says what a hand does once, and the press that brought it', () => {
        const heard: number[][] = [];
        const ports: string[] = [];
        const stop = followGamepads({ came: (port) => ports.push(`+${port}`), went: (port) => ports.push(`-${port}`), heard: (_port, bytes) => heard.push(bytes) });
        now = pad({ 0: 1 });
        tell('gamepadconnected');
        vi.advanceTimersByTime(50);
        expect(heard).toEqual([[0x90, 72, 100]]);
        // How hard it is held on changes nothing.
        now = pad({ 0: 0.4 });
        vi.advanceTimersByTime(50);
        expect(heard).toHaveLength(1);
        now = pad({ 7: 0.5 });
        vi.advanceTimersByTime(50);
        expect(heard.slice(1)).toEqual([[0x80, 72, 0], [0xb0, 20, 64]]);
        now = null;
        tell('gamepaddisconnected');
        expect(ports).toEqual(['+Xbox 360 Controller (game pad)', '-Xbox 360 Controller (game pad)']);
        expect(vi.getTimerCount()).toBe(0);
        stop();
    });
});
