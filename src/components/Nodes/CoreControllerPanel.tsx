/**
 * The device and the controls of a `midi.in` on the core.
 *
 * The device row says which input the node hears (by its `name`, its number,
 * or every one) and whether it is plugged in now, and opens the device
 * browser to choose another. Below it the node's map is drawn as a
 * controller: eight knobs, four faders and eight pads, each lit by what its
 * output holds. A control the map gives shows its controller; one it does not
 * is dim. Clicking a control waits for the next one the person touches on the
 * device and binds it (`bind`); clicking again stops waiting; Alt-click takes
 * it out of the map. Each binding is one step of undo.
 *
 * A MiniLab 3 (by its name, or the map its preset gives) is labelled as one:
 * its preset map is the device-tested one the old MiniLab face read.
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, NodeFold, StatusPill, Hint } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { useMIDIStore } from '../../store/midiStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreValue } from '../../core/useCoreValue';
import { entryLabel, isMiniLab, mapWith, MAPPED_OUTPUTS, MINILAB3_MAP, nameMatches, readMap, type MappedOutput } from '../../core/coreControllers';
import { quoteText } from '../../core/protocol';
import './CoreControllerPanel.css';

const KNOBS = MAPPED_OUTPUTS.slice(0, 8);
const FADERS = MAPPED_OUTPUTS.slice(8, 12);
const PADS = MAPPED_OUTPUTS.slice(12);

const LABELS: Readonly<Record<string, string>> = { k: 'Knob', f: 'Fader', p: 'Pad' };

/** One control: lit by its output's value while the map gives it. */
const Control = memo(function Control({ node, output, entry, waiting, learns, onPick }: {
    node: string;
    output: MappedOutput;
    entry: string | undefined;
    waiting: boolean;
    /** Whether the engine can learn a control touched on a device (not in a page). */
    learns: boolean;
    onPick: (output: MappedOutput, forget: boolean) => void;
}) {
    // Only a given output is watched: the others hold nothing.
    const raw = useCoreValue(entry ? `${node}.${output}` : null);
    const value = entry ? Math.max(0, Math.min(1, Number(raw) || 0)) : 0;
    const name = `${LABELS[output[0]!]} ${output.slice(1)}`;
    const title = !learns
        ? entry
            ? `${name} (${output}) plays ${entryLabel(entry)}. Alt-click to take it out`
            : `${name} (${output}) is not mapped`
        : waiting
        ? `${name}: touch a control on the device to bind it, or click to stop waiting`
        : entry
            ? `${name} (${output}) plays ${entryLabel(entry)}. Click to bind another control, Alt-click to take it out`
            : `${name} (${output}) is not mapped. Click, then touch a control on the device to bind it`;
    return <Hint hint={title}><button
        type="button"
        className={`core-control core-control--${output[0]}${entry ? ' is-mapped' : ''}${waiting ? ' is-waiting' : ''}`}
        style={{ '--core-control-value': value } as React.CSSProperties}
        aria-label={title}
        aria-pressed={waiting}
        data-core-control={output}
        onClick={(event) => onPick(output, event.altKey)}
    >
        <span className="core-control__fill" aria-hidden="true" />
        <span className="core-control__name">{output}</span>
    </button></Hint>;
});

/** Which device a `midi.in` hears, and its controls. */
export function ControllerPanel({ node }: { node: GraphNode }) {
    const binding = useCoreRuntime((state) => state.binding);
    const inputs = useMIDIStore((state) => state.inputs);
    const data = node.data as Record<string, unknown>;
    const name = typeof data.name === 'string' ? data.name : '';
    const map = typeof data.map === 'string' ? data.map : '';
    const device = typeof data.device === 'number' ? Math.round(data.device) : 0;
    const given = useMemo(() => readMap(map), [map]);
    const [waiting, setWaiting] = useState<MappedOutput | null>(null);

    // The wait ends when the engine binds it, anyone takes it back, or the engine goes.
    useEffect(() => {
        if (!binding || !waiting) return undefined;
        const ref = `${node.id}.${waiting}`;
        const offBound = binding.session.on('bound', (bound) => bound === ref && setWaiting(null));
        const offUnbound = binding.session.on('unbound', (unbound) => unbound === ref && setWaiting(null));
        // An engine that went away waits for nothing this page asked.
        const offStatus = binding.session.on('status', (now) => now !== 'live' && setWaiting(null));
        return () => {
            offBound();
            offUnbound();
            offStatus();
        };
    }, [binding, node.id, waiting]);

    // A wait the panel can no longer see ends: the canvas hid (`CanvasActivity`)
    // or the node went, and the engine would bind the next control touched
    // where no one sees it.
    const waited = useRef<{ ref: string; cancel: () => void } | null>(null);
    useEffect(() => {
        waited.current = binding && waiting ? { ref: `${node.id}.${waiting}`, cancel: () => setWaiting(null) } : null;
    }, [binding, node.id, waiting]);
    useEffect(() => () => {
        const open = waited.current;
        if (!open) return;
        open.cancel();
        void useCoreRuntime.getState().binding?.bindControl(open.ref, false);
    }, []);

    const names = useMemo(() => [...inputs.values()].map((input) => input.name), [inputs]);
    // A number is the engine's own: an input before it that could not be opened is not listed here, and keeps its number.
    const numbered = device > 0 ? [...inputs.values()].find((input) => input.number === device)?.name : undefined;
    const heard = name ? names.find((n) => n.toLowerCase() === name.trim().toLowerCase()) ?? names.find((n) => nameMatches(name, n)) : numbered;
    const plugged = name || device > 0 ? Boolean(heard) : names.length > 0;
    const what = name ? name : device > 0 ? `Input ${device}` : 'Every device';
    const state = plugged ? (heard && heard !== name ? `hears ${heard}` : 'plugged in') : name || device > 0 ? 'not plugged in' : 'no device plugged in';
    const miniLab = isMiniLab(name) || map === MINILAB3_MAP;
    // A page has no devices of its own and learns no control: it plays what MIDI passes on.
    const learns = !inWebCore();

    const pick = (output: MappedOutput, forget: boolean) => {
        if (!binding) return;
        if (forget) {
            // Its wait goes with it, or the next control touched would map it again.
            if (waiting === output) {
                setWaiting(null);
                void binding.bindControl(`${node.id}.${output}`, false);
            }
            if (!given.has(output)) return;
            void binding.setInput(node.id, 'map', quoteText(mapWith(map, output, null)), 'Unbind control');
            return;
        }
        if (!learns) return;
        if (waiting === output) {
            setWaiting(null);
            void binding.bindControl(`${node.id}.${output}`, false);
            return;
        }
        setWaiting(output);
        void binding.bindControl(`${node.id}.${output}`).then((ok) => {
            if (!ok) setWaiting(null);
        });
    };

    const row = (outputs: readonly MappedOutput[], className: string) => <div className={`core-controls__row ${className}`}>
        {outputs.map((output) => <Control
            key={output}
            node={node.id}
            output={output}
            entry={given.get(output)}
            waiting={waiting === output}
            learns={learns}
            onPick={pick}
        />)}
    </div>;

    // The knobs, faders and pads are on the face once one of them does something.
    const controls = <div className="core-controls" role="group" aria-label={miniLab ? 'MiniLab 3 controls' : `${node.id} controls`}>
        <span className="core-controls__label">{miniLab ? 'MiniLab 3' : 'Controls'}{waiting ? ' · touch a control' : ''}</span>
        {row(KNOBS, 'core-controls__row--knobs')}
        {row(FADERS, 'core-controls__row--faders')}
        {row(PADS, 'core-controls__row--pads')}
    </div>;

    return <div className="core-controller" data-core-controller={miniLab ? 'minilab-3' : 'generic'}>
        {learns && <div className="core-controller__device">
            <Hint hint={name ? `Hears the device named ${name}` : undefined}><span className="core-controller__name">{what}</span></Hint>
            <output className="core-controller__state" aria-live="polite">
                <StatusPill status={plugged ? 'ok' : 'idle'}>{state}</StatusPill>
            </output>
            <Button
                variant="ghost"
                className="core-controller__choose"
                title="Choose the device this node hears"
                onClick={() => useMIDIStore.getState().openBrowser(node.id)}
            >
                Choose…
            </Button>
        </div>}
        <NodeFold shown={given.size > 0 || waiting !== null}>{controls}</NodeFold>
    </div>;
}
