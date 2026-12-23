/**
 * What the hand would do differently now: a tool that is not the hand, snapping
 * that is off, a grid that was chosen, clips that push the ones after them.
 * Each stands in the ruler's corner only while it is so, and a press puts it
 * back. With nothing changed there is nothing to see.
 */

import type { ReactNode } from 'react';
import { Hint, IconEraser, IconMagnetOff, IconPencil, IconRipple, IconScissors } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useEditingContextStore, type GridUnit } from '../../store/editingContextStore';

const TOOLS = {
    draw: ['Draw', <IconPencil size={14} />],
    erase: ['Erase', <IconEraser size={14} />],
    knife: ['Cut', <IconScissors size={14} />],
} as const satisfies Record<string, readonly [string, ReactNode]>;

const gridWord = (unit: GridUnit): string => (unit === 'none' ? 'no grid' : unit);

export function HandMarks({ hands = true }: { hands?: boolean }) {
    const tool = useEditingContextStore((state) => state.viewports.arrangement.tool);
    const ripple = useEditingContextStore((state) => state.editMode === 'ripple');
    const loose = useEditingContextStore((state) => state.snapMode === 'off');
    const grid = useEditingContextStore((state) => state.gridUnit);
    const { setViewport, setEditMode, toggleSnap, setGridUnit } = useEditingContextStore.getState();
    const held = hands && tool in TOOLS ? TOOLS[tool as keyof typeof TOOLS] : null;
    return (
        <div className="arrangement-marks">
            {held && <Hint {...HINTS.markTool}><button type="button" data-mark="tool" aria-label={`${held[0]}. Back to the hand`} onClick={() => setViewport('arrangement', { tool: 'select' })}>{held[1]}</button></Hint>}
            {hands && ripple && <Hint {...HINTS.markRipple}><button type="button" data-mark="ripple" aria-label="Later clips move along. Turn it off" onClick={() => setEditMode('slide')}><IconRipple size={14} /></button></Hint>}
            {loose && <Hint {...HINTS.markSnap}><button type="button" data-mark="snap" aria-label="Nothing snaps. Turn snapping on" onClick={toggleSnap}><IconMagnetOff size={14} /></button></Hint>}
            {grid !== 'adaptive' && <Hint {...HINTS.markGrid}><button type="button" data-mark="grid" data-grid={grid} aria-label={`Grid: ${gridWord(grid)}. Back to the grid that follows the zoom`} onClick={() => setGridUnit('adaptive')}>{gridWord(grid)}</button></Hint>}
        </div>
    );
}
