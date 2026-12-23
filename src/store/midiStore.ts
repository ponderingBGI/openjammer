/**
 * MIDI Store - the MIDI inputs the engine lists (`components/MIDI/CoreMIDIHost.tsx`
 * fills them in), the device browser, and the devices offered in a toast.
 */

import { create } from 'zustand';
import type { MIDIDeviceInfo, MIDIDevicePreset } from '../midi/types';

interface MIDIStore {
    // Connected devices
    inputs: Map<string, MIDIDeviceInfo>;

    // Device browser state
    isBrowserOpen: boolean;
    browserSearchQuery: string;
    browserTargetNodeId: string | null;  // Which node opened the browser (for updating existing nodes)

    // Auto-detect toast state - Map of deviceId -> pending info
    pendingDevices: Map<string, {
        device: MIDIDeviceInfo;
        preset: MIDIDevicePreset | null;
    }>;

    // Browser
    openBrowser: (targetNodeId?: string) => void;
    closeBrowser: () => void;
    setSearchQuery: (query: string) => void;

    // Auto-detect
    addPendingDevice: (device: MIDIDeviceInfo, preset: MIDIDevicePreset | null) => void;
    removePendingDevice: (deviceId: string) => void;
}

export const useMIDIStore = create<MIDIStore>()((set, get) => ({
    inputs: new Map(),

    isBrowserOpen: false,
    browserSearchQuery: '',
    browserTargetNodeId: null,

    pendingDevices: new Map(),

    openBrowser: (targetNodeId) => set({
        isBrowserOpen: true,
        browserSearchQuery: '',
        browserTargetNodeId: targetNodeId || null,
    }),
    closeBrowser: () => set({ isBrowserOpen: false, browserTargetNodeId: null }),
    setSearchQuery: (query) => set({ browserSearchQuery: query }),

    addPendingDevice: (device, preset) => {
        const pendingDevices = new Map(get().pendingDevices);
        pendingDevices.set(device.id, { device, preset });
        set({ pendingDevices });
    },
    removePendingDevice: (deviceId) => {
        const pendingDevices = new Map(get().pendingDevices);
        pendingDevices.delete(deviceId);
        set({ pendingDevices });
    },
}));
