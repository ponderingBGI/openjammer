import { useLayoutEffect, type RefObject } from 'react';

/**
 * What lies in a card tells the card that it is there: `attribute` stands on the
 * nearest `card` around it for as long as one of its kind does, and counts them.
 * A rule could ask every card (`:has`), but then the browser looks the whole
 * canvas through again whenever anything on it comes or goes: 100 ms with 150 cards.
 */
export function useTells(here: RefObject<Element | null>, card: string, attribute: string) {
    useLayoutEffect(() => {
        const told = here.current?.closest(card);
        const count = (more: 1 | -1) => {
            const all = Number(told?.getAttribute(attribute)) + more;
            if (all > 0) told?.setAttribute(attribute, String(all));
            else told?.removeAttribute(attribute);
        };
        count(1);
        return () => count(-1);
    }, [here, card, attribute]);
}
