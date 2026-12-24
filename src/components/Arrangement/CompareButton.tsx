import { useRef, useState } from 'react';
import { Hint, IconCompare } from '@openjammer/oj-ui';
import { besideTrack, bringBeside, compare, useComparing } from '../../core/compare';
import { SOUND_ACCEPT } from '../../core/coreSamples';
import { HINTS } from '../../hints';
import { useArrangementStore } from '../../store/arrangementStore';

/** The own song or the finished one beside it: one press, and the other is heard. With none there yet, it asks for one. */
export function CompareButton() {
    const beside = useArrangementStore((state) => Boolean(besideTrack(state.arrangement)?.clips.length));
    const comparing = useComparing();
    const fileRef = useRef<HTMLInputElement>(null);
    const [coming, setComing] = useState(false);
    return (
        <>
            <Hint {...(beside ? HINTS.compare : HINTS.compareWith)}>
                <button type="button" className="arrangement-compare" aria-label={beside ? 'Compare' : 'Compare with a finished song'} aria-pressed={beside ? comparing : undefined} aria-busy={coming || undefined} disabled={coming} onClick={() => (beside ? void compare() : fileRef.current?.click())}><IconCompare size={16} /></button>
            </Hint>
            <input ref={fileRef} type="file" hidden accept={SOUND_ACCEPT} onChange={(event) => {
                const [file] = event.target.files ?? [];
                event.target.value = '';
                if (!file) return;
                setComing(true);
                void bringBeside({ file }).finally(() => setComing(false));
            }} />
        </>
    );
}
