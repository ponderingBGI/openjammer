/**
 * The sounds of the plugins on this computer, said by what they are: "warm
 * pad", "acid bass". Not among the registered commands: there are thousands.
 */

import { useCoreRuntime } from '../../core/coreRuntime';
import { playSound, soundsSaid } from '../../core/pluginSounds';
import { kindTitle } from '../../core/projection';
import type { Action, ActionCtx } from '../../store/commandRegistry';
import { usePaletteLearningStore } from '../../store/paletteLearningStore';
import type { Fitting } from './commands';

const idOf = ({ kind, file, key }: { kind: string; file: string; key: string }) => `sound.${kind}.${file}.${key}`;

/** How many are shown: alone, and under what else has the name. */
const [ALONE, BESIDE] = [5, 2];

/** The best of them for what is said; with others that fit, only those that are plainly meant. */
export function soundCommands(said: string, ctx: ActionCtx, alone: boolean, most = alone ? ALONE : BESIDE): Fitting[] {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return [];
    const { kinds } = binding.session;
    const { scoreFor } = usePaletteLearningStore.getState();
    const titleOf = (id: string) => {
        const kind = kinds.get(id);
        return kind && kind.plugin?.installed !== false ? kindTitle(kind) : undefined;
    };
    const seen = new Set<string>();
    const found = soundsSaid(said, { most: most * 2, whole: !alone, titleOf, worth: (sound) => Math.min(0.9, scoreFor(idOf(sound), ctx) / 10) });
    return found.filter(({ sound }) => {
        // Several in one plugin are called the same: the first of them stands for all.
        const name = `${sound.kind} ${sound.name.toLowerCase()}`;
        return !seen.has(name) && seen.add(name);
    }).slice(0, most).map(({ sound, whole }) => {
        const action: Action = {
            id: idOf(sound),
            title: `Add ${sound.name}`,
            from: kindTitle(kinds.get(sound.kind)!),
            group: 'Sounds',
            kind: sound.kind,
            targets: ['global'],
            run: (ctx) => void playSound(binding, sound, ctx),
        };
        return { action, named: whole, own: sound };
    });
}
