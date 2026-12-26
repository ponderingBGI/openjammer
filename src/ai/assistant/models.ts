/** The models each program of the person's can run on, as the program itself lists them: what the plan they have gives them. */

import { create } from 'zustand';
import { invokeAssistant, type Program } from './shell';

export interface Model {
    id: string;
    name: string;
    /** What it is good for, or whose it is. */
    about?: string;
    /** How long it can think before it acts, from the shortest, as its program calls that. */
    levels?: readonly Level[];
    /** It takes sound as it takes words. */
    hears?: boolean;
}

export interface Level {
    id: string;
    name: string;
    about?: string;
}

/** Kept from one start to the next: some ask their service first, and that takes seconds. */
const KEPT = 'openjammer.models.2';

function kept(): Partial<Record<Program, readonly Model[]>> {
    try {
        return (JSON.parse(localStorage.getItem(KEPT) ?? '{}') as Partial<Record<Program, readonly Model[]>> | null) ?? {};
    } catch {
        return {};
    }
}

export const useModels = create<{ of: Partial<Record<Program, readonly Model[]>>; looking: ReadonlySet<Program> }>(() => ({ of: kept(), looking: new Set() }));

const looked = new Set<Program>();

/** Have a program say its models, once a launch: new ones come with a new day. */
export async function lookForModels(who: Program): Promise<void> {
    if (looked.has(who)) return;
    looked.add(who);
    const looking = (is: boolean) => useModels.setState((state) => ({ looking: new Set([...state.looking].filter((one) => one !== who).concat(is ? who : [])) }));
    looking(true);
    try {
        const found = await invokeAssistant<Model[] | null>('assistant_models', { who });
        if (!found?.length) return;
        // Pi is set to one by the person, and goes by that until another is taken here.
        const all = who === 'pi' ? [{ id: '', name: 'The one Pi is set to' }, ...found] : found;
        useModels.setState((state) => ({ of: { ...state.of, [who]: all } }));
        localStorage.setItem(KEPT, JSON.stringify(useModels.getState().of));
    } catch {
        // It is asked again the next time somebody looks.
        looked.delete(who);
    } finally {
        looking(false);
    }
}
