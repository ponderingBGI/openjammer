/**
 * CoreMIDIHost — the MIDI device browser, its cards and the connect and
 * disconnect toasts, fed by the engine instead of the browser's Web MIDI.
 *
 * On the core the engine opens the computer's MIDI inputs itself: `notes`
 * lists them (`midi <n> "<name>"`), and `midi opened` / `midi closed` say when
 * one comes or goes. Before the patch has a `midi.in`, asking `notes` makes the
 * engine list the inputs without opening any, and `midi plugged` / `midi
 * unplugged` say when one comes or goes; a `midi.in` added opens them. They fill the same `midiStore` slice the old integration
 * fills (`inputs`, `pendingDevices`), so `MIDIDeviceBrowser`, `MIDIDeviceCard`
 * and `useMIDIConnectionToast` draw them unchanged.
 *
 * A device is chosen by its name: a new `midi.in` is added with `name` set to
 * it (and a preset's `map`, the MiniLab 3's knobs, faders and pads), or the
 * node that opened the browser has its `name` set, one step of undo each.
 */

import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';
import { useMIDIStore } from '../../store/midiStore';
import { getPresetRegistry } from '../../midi';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { CORE_PRESETS } from '../../core/coreControllers';
import { addMidiIn, chooseDevice, coreDeviceId, deviceInfo, isMidiIn, nameOfDeviceId, nodesHearing } from '../../core/coreMidiDevices';
import { useMIDIConnectionToast } from './useMIDIConnectionToast';
import { MIDIDeviceBrowser } from './MIDIDeviceBrowser';

/** The engine's MIDI inputs, the browser over them, and the toasts when one comes or goes. */
export function CoreMIDIHost() {
    const binding = useCoreRuntime((state) => state.binding);
    const status = useCoreRuntime((state) => state.status);

    useEffect(() => {
        if (!binding || status !== 'live' || inWebCore()) return undefined;
        const session = binding.session;
        let alive = true;
        const refresh = async () => {
            const list = await session.midiInputs();
            if (!alive || !list) return;
            useMIDIStore.setState({ inputs: new Map(list.map(({ n, name }) => [coreDeviceId(name), deviceInfo(name, n)])) });
        };
        void refresh();
        const off = session.on('midi', (opened, name) => {
            void refresh();
            const store = useMIDIStore.getState();
            if (opened) {
                // Offered once a device comes that no node hears by its name yet.
                if (nodesHearing(binding, name).length === 0) store.addPendingDevice(deviceInfo(name), getPresetRegistry().matchDevice(name));
            } else {
                store.removePendingDevice(coreDeviceId(name));
                toast.info(`${name} was unplugged`, { description: 'The nodes that hear it wait for it to come back.' });
            }
        });
        return () => {
            alive = false;
            off();
        };
    }, [binding, status]);

    const handleAdd = useCallback((deviceId: string, presetId: string): boolean => {
        if (!binding) return false;
        useMIDIStore.getState().removePendingDevice(deviceId);
        void addMidiIn(binding, nameOfDeviceId(deviceId), presetId);
        return true;
    }, [binding]);

    const handleSelect = useCallback((deviceId: string | null, presetId: string): boolean => {
        if (!binding) return false;
        // A preset with no device plugged in hears the name the preset gives.
        const name = deviceId ? nameOfDeviceId(deviceId) : (CORE_PRESETS[presetId]?.name ?? '');
        // The device is chosen: its toast has done its job.
        if (deviceId) useMIDIStore.getState().removePendingDevice(deviceId);
        const target = useMIDIStore.getState().browserTargetNodeId;
        // The node that opened the browser, at the top or inside a group.
        if (target && isMidiIn(binding, target)) {
            void chooseDevice(binding, target, name, presetId);
            return true;
        }
        void addMidiIn(binding, name, presetId);
        return true;
    }, [binding]);

    useMIDIConnectionToast(handleAdd);

    // A page opens no devices: the browser's MIDI reaches a node from its MIDI button.
    if (inWebCore()) return null;
    return <MIDIDeviceBrowser onSelectDevice={handleSelect} />;
}
