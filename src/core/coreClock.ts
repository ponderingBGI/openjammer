/**
 * Playing in time with drum machines and synthesizers over MIDI's clock, as the
 * tempo in the top pill shows it.
 *
 * The engine sends and hears the clock (`clock` in core/docs/service.md). Which
 * machine leads and which follow is this computer's business and not the
 * song's: it is remembered here, by name, and asked for again whenever an
 * engine is met.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { useCoreLink } from './coreLink';
import { quoteText, unquoteText } from './protocol';
import { shownName } from '../midi/devices';

/** `no`: it cannot; else whether it does. */
type May = 'no' | 'off' | 'on';

export interface Machine {
    /** Its port, as the engine names it. */
    port: string;
    leads: May;
    follows: May;
    /** It was chosen and is not here, or sends no clock yet. */
    waits: boolean;
}

export const useCoreClock = create<{ machines: readonly Machine[] }>(() => ({ machines: [] }));

/** What a press on a machine does: from the one that sends a clock to the one that is sent it, to neither. */
export function nextWay({ leads, follows }: Machine): 'from' | 'to' | 'off' {
    if (follows === 'on') return 'off';
    if (leads === 'on') return follows === 'no' ? 'off' : 'to';
    return leads === 'off' ? 'from' : 'to';
}

/** Whether the tempo is not this song's alone to set: a machine leads, or others share it. */
export function tempoIsShared(): boolean {
    const { on, others } = useCoreLink.getState();
    return (on && others > 0) || leader(useCoreClock.getState().machines) !== undefined;
}

/** The machine whose tempo it is now. */
export const leader = (machines: readonly Machine[]): Machine | undefined => machines.find(({ leads, waits }) => leads === 'on' && !waits);

const LINE = /^("(?:[^"\\]|\\.)*") (?:gone|leads=(no|off|on) follows=(no|off|on)( waits=1)?)$/;

/** Read the words after `clock ` in a line of the engine; without `leads` it is gone. */
export function parseClockLine(rest: string): Machine | { port: string } | null {
    const found = LINE.exec(rest);
    if (!found) return null;
    const port = unquoteText(found[1]!);
    if (!found[2]) return { port };
    return { port, leads: found[2] as May, follows: found[3] as May, waits: found[4] !== undefined };
}

/** Ports a driver adds beside a device's own, which lead to nothing that plays. A DIN socket does lead somewhere. */
const NO_MACHINE = /midi through|\bmcu\b|\bhui\b|\balv\b|\bdaw\b|midi(in|out)[2-9]|\bctrl\b/i;

/** What to call a machine; `null` for one that is not worth offering. */
export function machineName({ port, leads, follows }: Machine): string | null {
    return leads === 'no' && follows === 'off' && NO_MACHINE.test(port) ? null : shownName(port);
}

const KEPT = 'oj-midi-clock';

function remembered(): Record<string, 'from' | 'to'> {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(KEPT) ?? '{}');
        if (!kept || typeof kept !== 'object') return {};
        return Object.fromEntries(Object.entries(kept).filter(([, way]) => way === 'from' || way === 'to')) as Record<string, 'from' | 'to'>;
    } catch {
        return {};
    }
}

/** What is chosen now is what it is the next time. */
function remember(): void {
    const chosen = useCoreClock.getState().machines.flatMap(({ port, leads, follows }) => (leads === 'on' ? [[port, 'from']] : follows === 'on' ? [[port, 'to']] : []));
    try {
        if (chosen.length) localStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(chosen)));
        else localStorage.removeItem(KEPT);
    } catch {
        // No storage: they are chosen again the next time.
    }
}

/** Follow the machines the engine knows. Returns the function that stops following. */
export function attachCoreClock(session: CoreSession): () => void {
    const ask = async () => {
        const answer = await session.request('clock');
        // A page's own engine does not know the word.
        if (!answer.ok) return;
        for (const [port, way] of Object.entries(remembered())) await session.request(`clock ${way} ${quoteText(port)}`);
    };
    const offs = [
        session.on('loaded', () => void ask()),
        session.on('clock', (rest) => {
            const said = parseClockLine(rest);
            if (!said) return;
            useCoreClock.setState(({ machines }) => {
                const others = machines.filter(({ port }) => port !== said.port);
                return { machines: 'leads' in said ? [...others, said].sort((a, b) => a.port.localeCompare(b.port)) : others };
            });
        }),
    ];
    if (session.status === 'live') void ask();
    return () => {
        for (const off of offs) off();
        useCoreClock.setState({ machines: [] });
    };
}

/** Have a machine lead (`from`), follow (`to`) or neither, and so again the next time. */
export async function setCoreClock(session: CoreSession, port: string, way: 'from' | 'to' | 'off'): Promise<void> {
    const answer = await session.request(`clock ${way} ${quoteText(port)}`);
    if (answer.ok) remember();
}
