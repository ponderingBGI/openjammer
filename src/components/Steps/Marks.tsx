import { createPortal } from 'react-dom';

const quoted = (id: string) => `"${CSS.escape(id)}"`;

/** What the step was about, ringed. */
export function Marks({ ids }: { ids: readonly string[] }) {
    const cards = ids.map((id) => `[data-canvas-node-root=${quoted(id)}] .oj-node`).join(', ');
    const clips = ids.map((id) => `[data-clip-id=${quoted(id)}]`).join(', ');
    return createPortal(<style>{ids.length ? `:is(${cards}, ${clips}) { outline: 3px solid var(--accent-primary); outline-offset: 2px; }` : ''}</style>, document.head);
}
