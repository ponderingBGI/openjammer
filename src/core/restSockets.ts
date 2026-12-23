/**
 * Which sockets a card shows until it is opened: one for each place a cable
 * goes, the first of the wires that go there together. With no wire on a side
 * it is the one a cable would most likely start from or go to, which is never
 * one a dial sets. The card draws by it, and who lays cards out reckons by it
 * how much room one takes.
 */

/** A port on one side of a card, and whether it carries a value: a pedal, a dial. */
export interface SidePort {
    id: string;
    value: boolean;
}

/** What is shown on one side, and for each other wired port the one its cable goes in at. `ends` are the nodes at the other end of each port's cables. */
export function restSockets(side: 'in' | 'out', ports: readonly SidePort[], ends: ReadonlyMap<string, ReadonlySet<string>>): { shown: Set<string>; goesIn: Map<string, string> } {
    const goesIn = new Map<string, string>();
    const places = new Map<string, string>();
    // Sound and notes speak for the wires beside them, never a pedal or a dial for them.
    for (const { id } of [...ports.filter(({ value }) => !value), ...ports.filter(({ value }) => value)]) {
        const place = [...ends.get(id) ?? []].sort().join(' ');
        if (!place) continue;
        const main = places.get(place);
        if (main === undefined) places.set(place, id);
        else goesIn.set(id, main);
    }
    if (places.size) return { shown: new Set(places.values()), goesIn };
    const main = ports.find(({ value }) => !value) ?? (side === 'out' ? ports[0] : undefined);
    return { shown: new Set(main ? [main.id] : []), goesIn };
}
