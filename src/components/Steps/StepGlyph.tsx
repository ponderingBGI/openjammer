/** The picture of a step on its line: what was done, in ink. */

import type { StepKind } from '../../steps/about';

const PATHS: Record<Exclude<StepKind, 'move'>, string> = {
    add: 'M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM8 5.4v5.2M5.4 8h5.2',
    delete: 'M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM6 6l4 4M10 6l-4 4',
    swap: 'M2.5 5.5h9.2M9.2 2.8l2.7 2.7-2.7 2.7M13.5 10.5H4.3M6.8 7.8l-2.7 2.7 2.7 2.7',
    cable: 'M2 4.5h1.6c4.4 0 4.4 7 8.8 7H14',
    turn: 'M4.2 12.4a5.4 5.4 0 1 1 7.6 0M8 8.4l2.6-3',
    notes: 'M2 4.5h4M5.5 8h5M10 11.5h4',
    clip: 'M2.5 4h11v8h-11zM5 9.5V8M7 10V6.5M9 9.5V7.5M11 9V8',
    song: 'M2 4.5h12M2 8h12M2 11.5h12M6 3v10',
};

export const StepGlyph = ({ kind }: { kind: Exclude<StepKind, 'move'> }) => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d={PATHS[kind]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);
