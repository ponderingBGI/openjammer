/**
 * "MIDI learn": what is pressed on the screen waits for a control of a device,
 * then the next (`learnControls`). It says how, and that it is on, until it is
 * ended: with Escape, by its name, or where it says so.
 */

import { toast } from 'sonner';
import { playedPorts } from '../../midi/devices';
import { learnControls, loadLibrary, useDevices } from '../../midi/deviceStore';
import { openWebMidi } from '../../midi/webMidi';
import { isEditableTarget } from '../../utils/editableTarget';

const SAYS = 'midi-learn';
/** What says it now: the last one still fades away when it is begun again at once, and must not end the new one. */
let says = 0;

const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || isEditableTarget(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    endMidiLearn();
};

export function endMidiLearn(): void {
    window.removeEventListener('keydown', onEscape, true);
    learnControls(false);
    toast.dismiss(`${SAYS}-${says}`);
}

export async function midiLearn(): Promise<void> {
    const { access } = useDevices.getState();
    if (access === 'unasked' || access === 'refused') await openWebMidi();
    if (!playedPorts(await loadLibrary(), useDevices.getState().here).length) {
        toast.error(useDevices.getState().access === 'refused' ? 'The browser does not let this page use MIDI' : 'No MIDI controller is plugged in', { id: SAYS });
        return;
    }
    learnControls(true);
    window.addEventListener('keydown', onEscape, true);
    const mine = ++says;
    toast('Press a dial or a button, then move a control', { id: `${SAYS}-${mine}`, duration: Infinity, action: { label: 'Done', onClick: endMidiLearn }, onDismiss: () => { if (mine === says) endMidiLearn(); } });
}
