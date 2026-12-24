/**
 * Which sockets a card shows until it is opened: one for each place a cable
 * goes, the first of the wires that go there together, and of those that go to
 * some of it (the wheel of one of two keyboards goes with the notes of both).
 * What a cable would most likely start from or go to is there whether or not a
 * wire is in it: the notes of what takes notes, else the first that no dial
 * sets. A keyboard unplugged goes back in where it was, also while the wheel
 * still turns the pitch. The card draws by it, and who lays cards out reckons
 * by it how much room one takes.
 */

import type { KindPort } from './protocol';

/** A port on one side of a card, and whether it carries a value: a pedal, a dial. */
export interface SidePort {
    id: string;
    value: boolean;
    /** A picture: no dial sets one, so a cable is the only way in. */
    picture?: boolean;
    notes?: boolean;
    /** Not what the card is for (`isAsideOutput`): shown only once a cable is in it. */
    aside?: boolean;
}

/** A port as the rule here reads it, by the id it has on the card. */
export const sidePort = (id: string, port: Pick<KindPort, 'flow' | 'type'> | undefined, aside = false): SidePort => ({ id, aside, value: port?.flow === 'value', picture: port?.type === 'picture', notes: port?.type === 'note' });

/** What is shown on one side, and for each other wired port the one its cable goes in at. `ends` are the nodes at the other end of each port's cables. */
export function restSockets(side: 'in' | 'out', ports: readonly SidePort[], ends: ReadonlyMap<string, ReadonlySet<string>>): { shown: Set<string>; goesIn: Map<string, string> } {
    const goesIn = new Map<string, string>();
    const places = new Map<string, ReadonlySet<string>>();
    // Sound and notes speak for the wires beside them, never a pedal or a dial for them.
    for (const { id } of [...ports.filter(({ value }) => !value), ...ports.filter(({ value }) => value)]) {
        const to = ends.get(id);
        if (!to?.size) continue;
        const main = [...places].find(([, place]) => [...to].every((end) => place.has(end)));
        if (main) goesIn.set(id, main[0]);
        else places.set(id, to);
    }
    const free = ports.filter(({ aside }) => !aside);
    const main = free.find(({ notes }) => notes) ?? free.find(({ value, picture }) => !value || picture) ?? (side === 'out' && !places.size ? free[0] : undefined);
    // Another way in for sound or notes speaks for the card as well, and then the first one can stay tucked away.
    const spoken = ports.some(({ id, value }) => !value && places.has(id));
    return { shown: new Set([...places.keys(), ...(main && !spoken ? [main.id] : [])]), goesIn };
}
