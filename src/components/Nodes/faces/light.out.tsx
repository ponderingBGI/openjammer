/** The face of `light.out`: what it sends, and why nothing gets out where nothing does. */

import { inWebCore } from '../../../core/coreSwitch';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { unquoteText } from '../../../core/protocol';
import { useCoreValue } from '../../../core/useCoreValue';
import { HINTS } from '../../../hints';
import { EmptyCue } from '../EmptyCue';
import { LampRow } from '../LampRow';
import { useSocket } from '../sockets';
import { useDialled } from '../useDialled';
import type { FaceProps } from './index';
import './light.out.css';

const BEAMS = <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M9 3.5h6l1 4H8zM8 11l-4 9.5M12 11v9.5M16 11l4 9.5" />
</svg>;

export default function Lamps({ node }: FaceProps) {
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const level = useDialled(node.id, 'level', driven.level, Number(data.level ?? 1)).value;
    const lamps = useDialled(node.id, 'lamps', driven.lamps, Number(data.lamps ?? 0)).value;
    const said = unquoteText(useCoreValue(`${node.id}.said`) ?? '');
    const socket = useSocket('picture');
    return <div className="lamps" data-core-live-panel="light.out" onMouseDown={(event) => event.stopPropagation()}>
        <div className="lamps__row">
            {socket && <div className="lamps__input">{socket}</div>}
            {driven.picture
                ? <LampRow from={driven.picture} lamps={Math.round(lamps)} level={level} label={`${node.id}: ${driven.picture}`} />
                : <EmptyCue glyph={BEAMS} words={inWebCore() ? HINTS.lampsPage : HINTS.lampsNone}>No light</EmptyCue>}
        </div>
        {said && <p className="core-play__note core-play__note--problem" role="alert">{said}</p>}
    </div>;
}
