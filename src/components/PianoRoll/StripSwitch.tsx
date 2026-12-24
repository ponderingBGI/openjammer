/** Under the keys, beside the strip below the notes: what it shows. A press goes on to the next. */

import { Hint, IconBend, IconVelocity, IconVibrato } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useEditingContextStore, type NoteStrip } from '../../store/editingContextStore';

const SHOWN = {
    velocity: { icon: IconVelocity, hint: HINTS.stripVelocity, next: 'bend' },
    bend: { icon: IconBend, hint: HINTS.stripBend, next: 'wheel' },
    wheel: { icon: IconVibrato, hint: HINTS.stripVibrato, next: 'velocity' },
} as const satisfies Record<NoteStrip, unknown>;

export function StripSwitch({ height, at }: { height: number; at: number }) {
    const strip = useEditingContextStore((state) => state.noteStrip);
    const { icon: Icon, hint, next } = SHOWN[strip];
    return (
        <Hint {...hint}>
            <button
                type="button" className="piano-strip-switch" aria-label={hint.hint} style={{ height, opacity: at }}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); useEditingContextStore.setState({ noteStrip: next }); }}
            ><Icon size={16} /></button>
        </Hint>
    );
}
