/**
 * What the outputs behind the canvas's cables say, for `cableSignal.ts` to
 * show: which output of the engine a cable comes from, and its `value` lines
 * read as what they are (`core/docs/service.md`, `watch`).
 */

import type { CableFeed, CableReading } from '../components/Canvas/cableSignal';
import type { Connection, GraphNode } from '../engine/types';
import { PANEL_IN, splitStoreId } from './coreGroups';
import { useCoreRuntime } from './coreRuntime';
import type { CoreValueHub } from './coreValues';
import { CORE_KIND_KEY, corePortName } from './projection';
import { splitRef, type KindPort } from './protocol';

/** What a note output says: how many notes began, the keys held now, and the last ones that began with how hard each was struck (0 to 1). */
export function readNotes(said: string): { count: number; held: number[]; began: { key: number; velocity: number }[] } {
    const [count, ...rest] = said.split(' ');
    const began = rest.filter((word) => word.startsWith('+')).map((word) => {
        const [key, hard] = word.slice(1).split(':');
        return { key: Number(key), velocity: Number(hard) / 127 };
    });
    return { count: Number(count) || 0, held: rest.filter((word) => !word.startsWith('+')).map(Number), began };
}

/** Read only the leading peak value of an audio stream line without allocating the wave array. */
export function readPeak(said: string): number {
    const gap = said.indexOf(' ');
    const peak = Number(gap < 0 ? said : said.slice(0, gap));
    return Number.isFinite(peak) ? peak : 0;
}

/** Read a value the engine said of an output. */
export function readCable(port: Pick<KindPort, 'flow' | 'type'>, said: string): CableReading {
    if (port.flow === 'value') return { carries: 'value', value: said };
    if (port.flow === 'event') {
        const { count, held } = readNotes(said);
        return { carries: 'notes', count, held: held.length };
    }
    const firstGap = said.indexOf(' ');
    if (firstGap < 0) return { carries: 'sound', peak: Number(said) || 0, wave: [] };
    const peak = Number(said.slice(0, firstGap)) || 0;
    const wave: number[] = [];
    let pos = firstGap + 1;
    const len = said.length;
    while (pos < len) {
        const next = said.indexOf(' ', pos);
        const end = next < 0 ? len : next;
        let i = pos;
        let sign = 1;
        if (i < end && said.charCodeAt(i) === 45) {
            sign = -1;
            i++;
        }
        let val = 0;
        let ok = i < end;
        for (; i < end; i++) {
            const d = said.charCodeAt(i) - 48;
            if (d < 0 || d > 9) {
                ok = false;
                break;
            }
            val = val * 10 + d;
        }
        wave.push((ok ? sign * val : Number(said.slice(pos, end))) / 99);
        pos = end + 1;
    }
    return { carries: 'sound', peak, wave };
}

const feeds = new WeakMap<CoreValueHub, Map<string, CableFeed>>();

function feedOf(hub: CoreValueHub, ref: string, port: KindPort): CableFeed {
    let known = feeds.get(hub);
    if (!known) feeds.set(hub, (known = new Map()));
    const key = `${ref} ${port.flow}`;
    let feed = known.get(key);
    if (!feed) {
        feed = {
            subscribe(listener) {
                const hear = (said: string | undefined) => { if (said !== undefined) listener(readCable(port, said)); };
                // One that is followed already says where it stands; an old answer would be news of what is past.
                if (hub.listening(ref)) hear(hub.get(ref));
                return hub.subscribe(ref, hear);
            },
        };
        known.set(key, feed);
    }
    return feed;
}

/**
 * The feed of a cable (or of a socket a cable is pulled from), or none when no
 * engine runs or the output is not known. A cable from a group's Inputs panel
 * carries what is wired into that input of the group from outside: of several
 * that add up there, the sum.
 */
export function cableFeed(nodes: ReadonlyMap<string, GraphNode>, connections: ReadonlyMap<string, Connection>, from: { sourceNodeId: string; sourcePortId: string }): CableFeed | null {
    const { hub, binding } = useCoreRuntime.getState();
    if (!hub || !binding) return null;
    let { sourceNodeId: node, sourcePortId: port } = from;
    for (;;) {
        const { holder, local } = splitStoreId(node);
        if (local !== PANEL_IN || holder === null) break;
        const [outside, another] = [...connections.values()].filter((wire) => wire.targetNodeId === holder && wire.targetPortId === port);
        if (!outside) return null;
        const sum = another && binding.session.patch.wires.get(`${holder}.${corePortName(port)}`);
        if (sum) {
            const [joint, out] = splitRef(sum);
            const adds = binding.session.kinds.get(binding.session.patch.nodes.get(joint)?.kind ?? '')?.out.find((one) => one.name === out);
            return adds ? feedOf(hub, sum, adds) : null;
        }
        ({ sourceNodeId: node, sourcePortId: port } = outside);
    }
    const kind = binding.session.kinds.get(String((nodes.get(node)?.data as Record<string, unknown> | undefined)?.[CORE_KIND_KEY]));
    const name = corePortName(port);
    const output = kind?.out.find((out) => out.name === name);
    return output ? feedOf(hub, `${node}.${name}`, output) : null;
}
