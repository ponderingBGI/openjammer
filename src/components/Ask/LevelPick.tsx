/** How long the model of the assistant thinks before it acts, in the words its program has for it: each has its own. */

import { useEffect, useRef, useState } from 'react';
import { Hint, Slider } from '@openjammer/oj-ui';
import { levelOf, levelsOf, thinkAt, type Account } from '../../ai/ask/account';
import { programOf } from '../../ai/assistant/programs';
import { useModels } from '../../ai/assistant/models';

/** Another assistant is started for each: not for every step of a pull. */
const RESTS_MS = 350;

export function LevelPick({ account }: { account: Account }) {
    useModels((state) => state.of[programOf(account.service)!]);
    const levels = levelsOf(account);
    const now = levelOf(account);
    const [pulled, setPulled] = useState<string | null>(null);
    const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(rests.current), []);
    if (levels.length < 2) return null;
    const at = Math.max(0, levels.findIndex(({ id }) => id === (pulled ?? now)));
    const { name, about } = levels[at]!;
    const put = (to: number) => {
        const { id } = levels[to]!;
        setPulled(id);
        clearTimeout(rests.current);
        rests.current = setTimeout(() => {
            setPulled(null);
            if (id !== now) thinkAt(account, id);
        }, RESTS_MS);
    };
    return (
        <div className="level-pick">
            <Hint hint={about || 'How long it thinks before it acts'} explain="Low answers soonest, which suits playing live. Higher takes longer, and more of your plan, and does harder things better. Kept for each model.">
                <span>Reasoning</span>
            </Hint>
            <Slider aria-label="Reasoning" aria-valuetext={name} value={at} min={0} max={levels.length - 1} onChange={put} />
            <output>{name}</output>
        </div>
    );
}
