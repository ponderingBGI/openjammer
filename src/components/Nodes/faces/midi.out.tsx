/** The card of `midi.out`: the machine it plays. One that is away stays chosen, and is played again once it is back. */

import { useMemo, useState } from 'react';
import { Button, DeviceSelect, Hint, StatusPill } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { usePlayable } from '../../../core/machines';
import { HINTS } from '../../../hints';
import { keptName, nameMatches, shownName } from '../../../midi/devices';
import { useDevices } from '../../../midi/deviceStore';
import { openWebMidi } from '../../../midi/webMidi';
import { useGraphStore } from '../../../store/graphStore';

export default function MidiOutPanel({ node }: { node: GraphNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const ports = usePlayable();
    const access = useDevices((state) => state.access);
    const [open, setOpen] = useState(false);
    const name = String((node.data as Record<string, unknown>).name ?? '');
    const here = name ? ports.find((port) => port === name) ?? ports.find((port) => nameMatches(name, port)) : undefined;
    const items = useMemo(() => [
        ...ports.map((port) => ({ id: port, label: shownName(port) })),
        ...(name && !here ? [{ id: name, label: shownName(name) }] : []),
    ], [ports, name, here]);
    // A page has to ask for the devices once.
    const ask = access === 'unasked' || access === 'refused';
    return <div data-core-live-panel="midi.out" onMouseDown={(event) => event.stopPropagation()}>
        {ask ? <Button variant="secondary" onClick={() => void openWebMidi()} {...HINTS.allowMidi}>MIDI</Button> : <Hint {...HINTS.machine} describe={false}><div className="core-input__route">
            <DeviceSelect
                items={items}
                value={here ?? name}
                open={open}
                onToggle={() => setOpen((was) => !was)}
                onSelect={(port) => {
                    setOpen(false);
                    if (port !== here) updateNodeData<NodeData>(node.id, { name: keptName(port) });
                }}
                ariaLabel={`${node.id} plays`}
                placeholder={items.length ? 'Choose a synth' : 'Plug in a synth'}
                disabled={!items.length}
            />
            {name && !here && <div className="oj-node__meta"><StatusPill status="warn" hint={HINTS.machineAway}>Unplugged</StatusPill></div>}
        </div></Hint>}
    </div>;
}
