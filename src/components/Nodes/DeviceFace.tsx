/**
 * A MIDI device on its card, as it lies on the table: every knob, fader, pad
 * and key where it is on the real one. A control lights as a hand moves it,
 * and is where its cable starts: drag from the knob to what it should turn.
 *
 * The lights are drawn past React: a knob sends hundreds of messages a second,
 * and each moves one style on one element.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type HTMLAttributes } from 'react';
import { Hint } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { HINTS } from '../../hints';
import { outputsOf, partOf, readMap } from '../../midi/controls';
import { pressName } from '../../core/presses';
import { readDoes } from '../../midi/does';
import { controlFor, controlName, nameMatches, readSource, sameSource } from '../../midi/devices';
import { hearsPort, onHeard, useDevices } from '../../midi/deviceStore';
import { drawnSize, type Face } from '../../midi/learn';
import { Spring } from '../../motion/spring';
import { MiniLab3 } from './looks/MiniLab3';
import { Piano } from './Piano';
import { heardName } from './useDeviceFace';
import './DeviceFace.css';

/** What makes an element the socket of an output of its node (`NodeWrapper`). */
export type Socket = (portId: string) => HTMLAttributes<HTMLElement> & { 'data-port-connected'?: true };

/** What stands in its middle until it is moved: a pitch wheel. */
const middle = (source: string) => source === 'bend';

/** The devices with a picture of their own: what is printed and drawn around their controls. */
const LOOKS = { minilab3: MiniLab3 } as const;

/** How far one step of an endless knob turns it on screen. */
const STEP = 1 / 40;

/** What a step of an endless knob says, by how it counts (`core/oj-notes`). */
function stepOf(steps: number, raw: number): number {
    if (steps === 1) return raw < 64 ? raw : raw - 128;
    if (steps === 2) return raw - 64;
    return raw < 64 ? raw : 64 - raw;
}

export const DeviceFace = memo(function DeviceFace({ node, device, socket }: { node: GraphNode; device: Face; socket?: Socket }) {
    const name = heardName(node);
    const here = useDevices((state) => state.here.some((port) => nameMatches(name, port)));
    const first = useDevices((state) => state.first[node.id] ?? -1);
    const { map, does } = node.data as Record<string, unknown>;
    const presses = useMemo(() => [...readDoes(typeof does === 'string' ? does : '')], [does]);
    const entries = useMemo(() => readMap(typeof map === 'string' ? map : ''), [map]);
    const outputs = useMemo(() => outputsOf(device.controls, entries, first), [device.controls, entries, first]);
    const pads = useMemo(() => new Set(device.controls.filter(([type]) => type === 'pad').flatMap((control) => {
        const { number, or } = readSource(control[2])!;
        return [number, or];
    })), [device.controls]);
    // A stick is as wide as its way across and as high as its way up.
    const sticks = useMemo(() => (device.sticks ?? []).flatMap(([across, up]) => {
        const [x, y] = [across, up].map((source) => device.controls.find((control) => control[2] === source));
        return x && y ? [[across, up, [x[3]!, y[4]!, x[5]!, y[6]!]] as const] : [];
    }), [device]);
    const face = useRef<HTMLDivElement>(null);
    const { width, height } = drawnSize(device);
    const Look = device.look && LOOKS[device.look];

    // Where the controls are, as far as anyone knows: what the map says until a hand moves one.
    const at = useRef(new Map<string, number>());
    const paint = useCallback((index: number, value: number) => {
        const element = face.current?.querySelector<HTMLElement>(`[data-control="${index}"]`);
        element?.style.setProperty('--at', String(value));
        element?.style.setProperty('--known', '1');
        const source = device.controls[index]?.[2] ?? '';
        face.current?.querySelector<HTMLElement>(`[data-across="${source}"]`)?.style.setProperty('--across', String(value));
        face.current?.querySelector<HTMLElement>(`[data-up="${source}"]`)?.style.setProperty('--up', String(value));
    }, [device.controls]);
    useLayoutEffect(() => {
        for (const [i, [, , source]] of device.controls.entries()) {
            const entry = entries.get(outputs[i]?.[0] ?? '');
            const value = at.current.get(source) ?? (entry && entry.start !== null ? partOf(entry, entry.start) : middle(source) ? 0.5 : undefined);
            if (value !== undefined) paint(i, value);
        }
    }, [device.controls, entries, outputs, paint]);

    useEffect(() => {
        const off = new Map<number, ReturnType<typeof setTimeout>>();
        const stop = onHeard((port, heard) => {
            if (!hearsPort(name, port)) return;
            const index = controlFor(device.controls, heard);
            const control = device.controls[index];
            if (!control || control[0] === 'keys') return;
            const steps = readSource(control[2])?.steps ?? 0;
            const value = steps ? (at.current.get(control[2]) ?? 0.5) + stepOf(steps, heard.raw) * STEP : heard.value;
            at.current.set(control[2], value);
            paint(index, value);
            const element = face.current?.querySelector<HTMLElement>(`[data-control="${index}"]`);
            element?.classList.add('is-touched');
            clearTimeout(off.get(index));
            // A pad or a button is lit while it is down; a knob for a moment after it moved.
            const held = heard.value > 0 && (control[0] === 'pad' || control[0] === 'button');
            if (!held) off.set(index, setTimeout(() => element?.classList.remove('is-touched'), 260));
        });
        return () => {
            stop();
            for (const timer of off.values()) clearTimeout(timer);
        };
    }, [device.controls, name, paint]);

    // The card grows into the device from what stood here: its keys stay at the bottom, the rest comes up above them.
    const drawn = useRef<number | null>(null);
    const spring = useRef<Spring | null>(null);
    useLayoutEffect(() => {
        const element = face.current;
        if (!element) return undefined;
        const from = drawn.current ?? 72;
        const show = (value: number) => {
            drawn.current = value;
            element.style.height = `${value}px`;
            element.style.setProperty('--grown', String(Math.min(1, Math.max(0, height === 72 ? 1 : value / height))));
        };
        if (from === height) {
            show(height);
            return undefined;
        }
        spring.current?.stop();
        spring.current = new Spring(from, { response: 0.5, damping: 0.82, onFrame: show });
        show(from);
        spring.current.to(height);
        return () => spring.current?.stop();
    }, [height]);

    return <div
        ref={face}
        className={`device${device.look ? ` device--${device.look}` : ''}${here ? '' : ' is-away'}`}
        style={{ width } as CSSProperties}
        role="group"
        aria-label={here ? device.name : `${device.name}, not plugged in`}
        data-device={device.name}
    >
        <div className="device__body" style={{ height }}>
            {Look && <Look name={name} controls={device.controls} />}
            {device.screen && <span className="device__screen" aria-hidden="true" style={place(device.screen, device.height)} />}
            {device.outline && <svg className="device__outline" viewBox={`0 0 100 ${device.height}`} aria-hidden="true"><path d={device.outline} /></svg>}
            {sticks.map(([across, up, box]) => <span key={across} className="device__stick" data-across={across} data-up={up} style={place(box, device.height)} aria-hidden="true" />)}
            {device.controls.map((control, index) => {
                const [type, label, source, x = 0, y = 0, w = 0, h = 0] = control;
                const style = place([x, y, w, h], device.height);
                if (type === 'keys') {
                    const { number, to } = readSource(source)!;
                    return <div key={source} className="device__keys" style={style}><Piano node={node.id} live={false} range={[number, to]} pads={pads} /></div>;
                }
                const [main, ...more] = outputs[index] ?? [];
                const from = main ? socket?.(main) : undefined;
                const words = controlName(control);
                const press = presses.find(([, other]) => sameSource(other, source))?.[0];
                return <Hint key={source} {...HINTS.deviceControl} hint={press ? `${words}: ${pressName(press)}` : words}><button
                    type="button"
                    {...from}
                    className={`device__control device__control--${type}${type === 'wheel' && w > h ? ' is-across' : ''}${sticks.some((one) => one.includes(source)) ? ' is-stick' : ''}${from?.['data-port-connected'] ? ' is-wired' : ''}${device.guessed?.has(source) ? ' is-guessed' : ''}`}
                    style={style}
                    aria-label={words}
                    tabIndex={-1}
                    data-control={index}
                    onMouseDown={(event) => {
                        // More controls than outputs: the one under the hand gets one before its cable starts.
                        const start = main ?? outputsOf(device.controls, entries, index)[index]?.[0];
                        if (!main) useDevices.setState((state) => ({ first: { ...state.first, [node.id]: index } }));
                        if (start) socket?.(start).onMouseDown?.(event);
                    }}
                >
                    <span className="device__cap" aria-hidden="true">{type === 'pad' || type === 'button' ? <span className="device__label">{label}</span> : null}</span>
                    {more.map((output) => <span key={output} className="device__end" aria-hidden="true" data-node-id={node.id} data-port-id={output} />)}
                </button></Hint>;
            })}
        </div>
    </div>;
});

/** Places are in hundredths of the width; down is told in hundredths of the height. */
function place([x, y, w, h]: readonly [number, number, number, number], height: number): CSSProperties {
    return { left: `${x}%`, top: `${(y / height) * 100}%`, width: `${w}%`, height: `${(h / height) * 100}%` };
}
