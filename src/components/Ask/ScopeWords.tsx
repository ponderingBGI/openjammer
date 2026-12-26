/**
 * What the search can be made smaller to, as words to press: at first the
 * groups of all there is, and in one of them its parts. A press writes the
 * words into the field, where they can be typed as well.
 */

import type { TagChoice } from '../Library/shelf';
import { SCOPES, wordsFor, type Scoped } from './narrower';

export function Scopes({ scoped, tags, onSay }: { scoped: Scoped | undefined; tags?: readonly TagChoice[]; onSay: (words: string) => void }) {
    const [top, part] = scoped?.path ?? [];
    const choices = top ? [top, ...top.parts] : SCOPES;
    if (top && tags) {
        // Sounds have no families but the words the person has for them.
        const { rest } = scoped!;
        const without = (name: string) => rest.split(' ').filter((word) => word !== name).join(' ');
        return tags.length ? (
            <div className="ask-scopes" role="group" aria-label="Of your sounds">
                {tags.map(({ key, name, pressed }) => <button key={key} type="button" tabIndex={-1} aria-pressed={pressed} onPointerDown={(event) => event.preventDefault()} onClick={() => onSay(wordsFor([top], pressed ? without(name.toLowerCase()) : [rest, name.toLowerCase()].filter(Boolean).join(' ')))}>{name}</button>)}
            </div>
        ) : null;
    }
    if (top && !top.parts.length) return null;
    return (
        <div className="ask-scopes" role="group" aria-label={top ? `Of the ${top.name.toLowerCase()}` : 'Look among'}>
            {choices.map((one) => {
                const whole = one === top;
                const on = whole ? !part : one === part;
                return (
                    <button
                        key={one.place}
                        type="button"
                        tabIndex={-1}
                        aria-pressed={top ? on : undefined}
                        // What is typed keeps the focus.
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onSay(on ? (whole ? '' : wordsFor([top!], scoped!.rest)) : wordsFor(top && !whole ? [top, one] : [one], scoped?.rest))}
                    >
                        {whole ? 'All' : one.name}
                    </button>
                );
            })}
        </div>
    );
}
