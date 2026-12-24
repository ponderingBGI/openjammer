import { Hint, IconShare } from '@openjammer/oj-ui';
import { SEND_KIND } from '../../core/joins';
import { useCoreRuntime } from '../../core/coreRuntime';
import { HINTS } from '../../hints';
import { useArrangementStore } from '../../store/arrangementStore';
import { nextShared, share } from './sending';

/** In the ruler's corner: the song gets a reverb that its tracks share, then a delay. */
export function ShareButton() {
    const next = useArrangementStore((state) => nextShared(state.arrangement?.tracks ?? []));
    const can = useCoreRuntime((state) => state.binding?.session.kinds.has(SEND_KIND));
    if (!can) return null;
    return <Hint {...HINTS.shareEffect} hint={`${next.name} for all`}><button type="button" className="arrangement-corner__button" aria-label={`Share a ${next.name.toLowerCase()}`} onClick={() => share(next)}><IconShare size={15} /></button></Hint>;
}
