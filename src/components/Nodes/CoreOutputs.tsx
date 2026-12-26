/**
 * What a core node's value outputs hold now, under its face: a number as a
 * readout, a `level` as a meter, a colour as a chip, text as text. What it says
 * of itself (`said`) is a sentence while it makes nothing. Each output
 * is watched only while this is on screen (`CoreValueHub`).
 *
 * Sound and notes are not listed here: their cables show them.
 */

import { memo, useEffect, useRef } from 'react';
import { Meter, NodeFold, useNodeRest, type MeterHandle } from '@openjammer/oj-ui';
import { cssOfColour } from '../../core/colourLight';
import type { KindPort } from '../../core/protocol';
import { portWords } from '../../core/portWords';
import { holdsNothing, isLevel, readout } from '../../core/readout';
import { JOB_OUTPUTS } from '../../core/corePictures';
import { useCoreMeter, useCoreValue, useSeenValue } from '../../core/useCoreValue';
import { PictureThumb } from './CorePicture';
import './CoreOutputs.css';

const LevelRow = memo(function LevelRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    const meter = useRef<MeterHandle>(null);
    useCoreMeter(`${nodeId}.${port.name}`, meter);
    return <li className="core-outputs__row">
        <span className="core-outputs__name">{portWords(port.name)}</span>
        <Meter ref={meter} bars={10} height={12} barWidth={4} label={`${nodeId} ${port.name}`} />
    </li>;
});

const ValueRow = memo(function ValueRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    const { open } = useNodeRest();
    // A number waits in the fold until the card is opened. A text in it says whether there is a row at all.
    const value = useSeenValue(`${nodeId}.${port.name}`, port.type === 'number' && !open);
    // A text with nothing in it says nothing.
    if (port.type === 'text' && holdsNothing(value)) return null;
    return <li className="core-outputs__row">
        <span className="core-outputs__name">{portWords(port.name)}</span>
        {port.type === 'colour'
            ? <output className="core-outputs__chip" style={{ background: cssOfColour(value) }} aria-label={`${nodeId} ${port.name} ${readout(port, value)}`} />
            : <output className="core-outputs__value" aria-label={`${nodeId} ${port.name}`}>{readout(port, value)}</output>}
    </li>;
});

/** What a node says of itself, as a sentence, while it makes nothing: what is missing, or what is wrong. */
const SaidRow = memo(function SaidRow({ nodeId, said, made }: { nodeId: string; said: KindPort; made: KindPort }) {
    const words = readout(said, useCoreValue(`${nodeId}.${said.name}`));
    const nothing = holdsNothing(useCoreValue(`${nodeId}.${made.name}`));
    if (!nothing || !words || words === '–') return null;
    return <p className="core-outputs__said" aria-label={`${nodeId} ${said.name}`}>{words.charAt(0).toUpperCase() + words.slice(1)}</p>;
});

/** A picture output: its name and a thumbnail of what it holds. */
const PictureRow = memo(function PictureRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    return <li className="core-outputs__row core-outputs__row--picture" data-picture-output={port.name}>
        <span className="core-outputs__name">{portWords(port.name)}</span>
        <PictureThumb refName={`${nodeId}.${port.name}`} />
    </li>;
});

/** The types a card can read out. */
const READ: ReadonlySet<string> = new Set(['number', 'text', 'colour', 'picture']);

/** The live value outputs of a core node. Renders nothing for a kind with none. */
export const CoreOutputs = memo(function CoreOutputs({ nodeId, outputs }: { nodeId: string; outputs: readonly KindPort[] }) {
    // What only a cable can take (`model.lora`, bytes) is a socket; how far a job is, its own card's work to show.
    const shown = outputs.filter((port) => port.flow === 'value' && READ.has(port.type) && !JOB_OUTPUTS.has(port.name) && port.name !== 'said');
    const said = outputs.find((port) => port.name === 'said' && port.type === 'text');
    const made = outputs.find((port) => port.name !== 'said');
    const list = useRef<HTMLDivElement>(null);
    // The canvas measures itself again on any `transitionend` that reaches its
    // surface: a forced layout of the whole canvas. A meter's transitions (the
    // clip colour; the bars have none here, see the CSS) end here instead.
    useEffect(() => {
        const element = list.current;
        if (!element) return undefined;
        const stop = (event: Event) => event.stopPropagation();
        element.addEventListener('transitionend', stop);
        return () => element.removeEventListener('transitionend', stop);
    }, [shown.length]);
    if (!shown.length && !(said && made)) return null;
    // A meter, a colour and a picture are seen at a glance and stay on the card; a number waits until it is opened.
    const seen = shown.filter((port) => port.type === 'picture' || port.type === 'colour' || isLevel(port));
    const read = shown.filter((port) => !seen.includes(port));
    return <div ref={list} className="core-outputs__all">
        {seen.length > 0 && <ul className="core-outputs" aria-label="Outputs">
            {seen.map((port) => (port.type === 'picture'
                ? <PictureRow key={port.name} nodeId={nodeId} port={port} />
                : isLevel(port)
                    ? <LevelRow key={port.name} nodeId={nodeId} port={port} />
                    : <ValueRow key={port.name} nodeId={nodeId} port={port} />))}
        </ul>}
        {read.length > 0 && <NodeFold><ul className="core-outputs" aria-label="Values">
            {read.map((port) => <ValueRow key={port.name} nodeId={nodeId} port={port} />)}
        </ul></NodeFold>}
        {said && made && <NodeFold><SaidRow nodeId={nodeId} said={said} made={made} /></NodeFold>}
    </div>;
});
