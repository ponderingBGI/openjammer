import { useRef, useState } from 'react';
import './NameField.css';

/**
 * A name in the hand, right where it stands: the words stay in their place and
 * what holds them grows with them. Enter or a press elsewhere gives the name,
 * Escape leaves it as it was.
 */
export function NameField({ name, onName, onLeave }: { name: string; onName: (name: string) => void; onLeave: () => void }) {
    const [draft, setDraft] = useState(name);
    // The field going away takes the hand out of it once more.
    const over = useRef(false);
    const leave = (then: () => void) => {
        if (over.current) return;
        over.current = true;
        then();
    };
    const take = () => leave(() => onName(draft.trim()));
    return (
        // The header moves the card, and a double click on the card opens a plugin: in here both are the field's.
        <span className="name-field is-naming" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
            <span aria-hidden="true">{draft || name}</span>
            <input
                aria-label="Name"
                autoFocus
                size={1}
                spellCheck={false}
                value={draft}
                placeholder={name}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') take();
                    if (event.key === 'Escape') leave(onLeave);
                    // Letters are for the name, not the notes, the tools or the canvas.
                    event.stopPropagation();
                }}
                onBlur={take}
            />
        </span>
    );
}
