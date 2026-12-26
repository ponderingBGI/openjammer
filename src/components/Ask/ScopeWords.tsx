/**
 * What the search can be made smaller to, as words to press: at first the
 * groups of all there is, and in one of them its parts. A press writes the
 * words into the field, where they can be typed as well. They stand in one
 * line, and the last word in it shows the others.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import type { TagChoice } from '../Library/shelf';
import { SCOPES, wordsFor, type Scoped } from './narrower';

interface Word {
    key: string;
    name: string;
    pressed?: boolean;
    says: string;
}

/** How wide the word that shows the others is, with the room before it. */
const MORE = 64;

function Line({ label, words, onSay }: { label: string; words: readonly Word[]; onSay: (words: string) => void }) {
    const line = useRef<HTMLDivElement>(null);
    const [fit, setFit] = useState(words.length);
    const [all, setAll] = useState(false);
    const names = words.map(({ name }) => name).join('\n');
    useLayoutEffect(() => {
        const own = line.current;
        if (!own) return;
        const measure = () => {
            const buttons = [...own.querySelectorAll<HTMLElement>('[data-word]')];
            const start = buttons[0]?.offsetLeft ?? 0;
            const ends = buttons.map((one) => one.offsetLeft - start + one.offsetWidth);
            const { paddingLeft, paddingRight } = getComputedStyle(own);
            const wide = own.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
            setFit(!wide || ends.at(-1)! <= wide ? buttons.length : ends.filter((end) => end <= wide - MORE).length);
        };
        measure();
        void document.fonts?.ready.then(measure);
    }, [names]);
    // The one that is on is never among those not shown.
    const open = all || words.findIndex(({ pressed }) => pressed) >= fit;
    return (
        <div ref={line} className="ask-scopes" data-all={open || undefined} role="group" aria-label={label}>
            {words.map(({ key, name, pressed, says }, n) => (
                <button
                    key={key}
                    data-word
                    type="button"
                    tabIndex={-1}
                    aria-pressed={pressed}
                    data-over={(!open && n >= fit) || undefined}
                    // What is typed keeps the focus.
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => onSay(says)}
                >
                    {name}
                </button>
            ))}
            {!open && fit < words.length && <button type="button" className="ask-scopes__more" tabIndex={-1} aria-expanded={false} onPointerDown={(event) => event.preventDefault()} onClick={() => setAll(true)}>More</button>}
        </div>
    );
}

export function Scopes({ scoped, tags, has, onSay }: { scoped: Scoped | undefined; tags?: readonly TagChoice[]; has: (place: string) => boolean; onSay: (words: string) => void }) {
    const [top, part] = scoped?.path ?? [];
    if (!top) return <Line key="all" label="Look among" onSay={onSay} words={SCOPES.filter(({ place }) => has(place)).map((one) => ({ key: one.place, name: one.name, says: wordsFor([one]) }))} />;
    const { rest } = scoped!;
    if (tags) {
        // Sounds have no families but the words the person has for them.
        const without = (name: string) => rest.split(' ').filter((word) => word !== name).join(' ');
        return tags.length ? <Line key={top.id} label="Of your sounds" onSay={onSay} words={tags.map(({ key, name, pressed }) => ({ key, name, pressed, says: wordsFor([top], pressed ? without(name.toLowerCase()) : [rest, name.toLowerCase()].filter(Boolean).join(' ')) }))} /> : null;
    }
    const parts = top.parts.filter((one) => one === part || has(one.place));
    if (!parts.length) return null;
    return (
        <Line
            key={top.id}
            label={`Of the ${top.name.toLowerCase()}`}
            onSay={onSay}
            words={[
                { key: top.place, name: 'All', pressed: !part, says: part ? wordsFor([top], rest) : '' },
                ...parts.map((one) => ({ key: one.place, name: one.name, pressed: one === part, says: wordsFor(one === part ? [top] : [top, one], rest) })),
            ]}
        />
    );
}
