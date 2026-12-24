import type { HeardWhat } from '../../../core/CoreSession';
import { EmptyPad } from './EmptyPad';
import { padsLaid, PADS_WIDTH } from './pads';
import { useFill } from './useFill';

const { pads: [PLACE], height: HEIGHT } = padsLaid(1);

interface SoundWellProps {
    node: string;
    /** The speaker whose sound it takes. */
    speaker: string | null;
    onKeep: (what: HeardWhat) => Promise<boolean>;
    /** Ask for a sound from the library. */
    onAsk: () => void;
    /** The library is open for it. */
    waits: boolean;
    /** A sound is held over it. */
    over: boolean;
}

/** The place for the one sound a card plays, as a sampler has it for the next of its own. */
export function SoundWell({ node, speaker, onKeep, onAsk, waits, over }: SoundWellProps) {
    const fill = useFill(speaker, onKeep, onAsk, waits);
    return <svg className="pads sound-well" viewBox={`0 0 ${PADS_WIDTH} ${HEIGHT}`} role="group" aria-label={`${node} sound`}>
        <EmptyPad pad={PLACE!} fill={fill} near={false} over={waits || over} />
    </svg>;
}
