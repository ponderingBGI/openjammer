/**
 * Mute, one press away on a resting card: a Speaker's, a Microphone's. It stays
 * red while it is on, to be seen from across a stage. Held while a pad or a
 * pedal is pressed it goes to that one from then on, as a dial does
 * (`PortDial.tsx`).
 */

import { IconButton, IconMute, IconSpeaker } from '@openjammer/oj-ui';
import { PortDial } from './PortDial';
import './MuteButton.css';

export interface MuteButtonProps {
    node: string;
    /** What is muted, as the button is called: "speaker". */
    what: string;
    muted: boolean;
    /** The output that drives it, where one does. */
    from: string | undefined;
    onMute: (muted: boolean) => void;
    /** The word a pad has for it (`midi/does.ts`): each press then turns it over. */
    press?: string;
}

export function MuteButton({ node, what, muted, from, onMute, press }: MuteButtonProps) {
    return <PortDial node={node} port="mute" from={from} value={muted ? 1 : 0}>{({ value, driven }, turn) => {
        const on = value >= 0.5;
        return <IconButton
            className="mute-button"
            data-press={press}
            variant="node"
            label={on ? `Unmute ${what}` : `Mute ${what}`}
            aria-pressed={on}
            disabled={driven}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={() => (turn ? turn(on ? 0 : 1) : onMute(!on))}
            icon={on ? <IconMute size={16} /> : <IconSpeaker size={16} />}
        />;
    }}</PortDial>;
}
