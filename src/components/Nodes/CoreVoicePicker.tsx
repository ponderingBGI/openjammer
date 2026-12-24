/**
 * What an instrument's card plays (`instrument.*`, `audio.voice`, `audio.drums`,
 * `audio.soundfont`), and all it could play instead: a press on the name opens
 * them as small pictures. The card comes close for it, and they stand in the
 * place of its dials.
 *
 * One that is pressed is heard at once (`tryOut.ts`), and the pictures stay, so
 * one after the other is tried while the song goes on. They go when the card is
 * closed, with Escape or with another press on the name. While a keyboard is switched on its
 * letters go on playing; without one they are typed to find an instrument.
 *
 * A picture makes the node that instrument (`playInstrument`), or sets a font's
 * `bank` and `preset` (`coreInstruments.ts`), each as one step of undo.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Hint, Input } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import { modeNode } from '../../core/coreKeys';
import { instrumentRows, isCurrent, soundfontRows } from '../../core/coreInstruments';
import { useCoreRuntime } from '../../core/coreRuntime';
import { playInstrument } from '../../core/names';
import { tryOut } from '../../core/tryOut';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { comeClose, makeRoomFor, stepBack } from '../Canvas/cardRoom';
import { KindToy } from './drawn/KindToy';
import { playedBy, playedName } from './playedBy';
import './CoreVoicePicker.css';

const COLUMNS = 5;
const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS };

/** The picker of an instrument or a SoundFont node. */
export function VoicePicker({ node, kind }: { node: GraphNode; kind: string }) {
    const driven = (node.data.coreDriven ?? {}) as Record<string, string>;
    const wired = (kind === 'audio.soundfont' ? ['bank', 'preset'] : ['family']).filter((port) => port in driven);
    const name = playedName(node, kind);
    const things = useId();
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [asked, setAsked] = useState(false);
    const inside = useCanvasStore((state) => state.roomNodeId === node.id);
    const open = asked && inside;
    if (asked && !inside) setAsked(false);
    // The pictures are wider than the dials.
    useEffect(() => { if (inside) makeRoomFor(node.id); }, [open, inside, node.id]);
    /** Whether the card has come close only for this. */
    const cameClose = useRef(false);
    const show = () => {
        cameClose.current = !inside;
        if (!inside) {
            useGraphStore.getState().selectNode(node.id);
            comeClose(node.id);
        }
        setAsked(true);
    };
    const close = () => {
        setAsked(false);
        if (cameClose.current) stepBack();
        buttonRef.current?.focus({ preventScroll: true });
    };
    return <div className="core-voice-picker" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        // Space and Enter press what has focus here; they are not the canvas's.
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        event.preventDefault();
        close();
    }}>
        <Hint
            hint={wired.length ? `${wired.join(' and ')} ${wired.length > 1 ? 'are' : 'is'} driven by ${wired.map((port) => driven[port]).join(', ')}` : 'Choose what it plays'}
            explain={wired.length || kind !== 'audio.soundfont' ? undefined : 'General MIDI names; a font of its own may keep other presets, set by number in More.'}
        ><button
            ref={buttonRef}
            type="button"
            className="core-voice-picker__name"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? things : undefined}
            aria-label={`${node.id} plays ${name}: choose an instrument`}
            // One of them sets every port at once, so a wire on any leaves the choice to the wire.
            disabled={wired.length > 0}
            onClick={() => (open ? close() : show())}
        >
            <span className="core-voice-picker__label">{name}</span>
            <span className="core-voice-picker__caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button></Hint>
        {open && <Things id={things} node={node} kind={kind} />}
    </div>;
}

function Things({ id, node, kind }: { id: string; node: GraphNode; kind: string }) {
    const kinds = useCoreRuntime((state) => state.binding?.session.kinds);
    const values = playedBy(node, kind);
    const [query, setQuery] = useState('');
    const rows = useMemo(() => (kind === 'audio.soundfont' ? soundfontRows(query) : instrumentRows(query)), [kind, query]);
    const playing = rows.findIndex((row) => (row.choice ? row.choice.kind === kind : isCurrent(row, values)));
    /** Which one the hand or an arrow points at: until then the one it plays, or the first that was found. */
    const [pointed, setPointed] = useState<{ query: string; at: number } | null>(null);
    const at = pointed?.query === query ? Math.min(pointed.at, rows.length - 1) : Math.max(0, playing);
    const searchRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!modeNode()) searchRef.current?.focus({ preventScroll: true });
    }, []);
    const listRef = useRef<HTMLUListElement>(null);
    const intoSight = (index: number) => listRef.current?.children[index]?.scrollIntoView?.({ block: 'nearest' });
    // Turned to from beside the name, it is seen here too.
    useEffect(() => { intoSight(playing); }, [playing]);

    const choose = (index: number) => {
        const row = rows[index];
        if (!row) return;
        const { choice, sets } = row;
        const heard = () => tryOut(node.id, choice ?? { kind: row.kind, name: row.label, sets });
        // The one it plays is heard again.
        if (index === playing) return heard();
        if (choice) return void playInstrument(node.id, choice).then(heard);
        useGraphStore.getState().updateNodeData<NodeData>(node.id, { ...sets });
        void useCoreRuntime.getState().binding?.idle().then(heard);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') choose(at);
        const step = STEPS[event.key];
        // In a word the arrows go along it.
        if (!step || (query && Math.abs(step) === 1)) return;
        event.preventDefault();
        event.stopPropagation();
        const to = at + step;
        if (!rows[to]) return;
        setPointed({ query, at: to });
        intoSight(to);
    };
    return <div className="core-voice-picker__things">
        <Input
            ref={searchRef}
            className="core-voice-picker__search"
            placeholder="Search instruments…"
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={rows[at] ? `${id}-${at}` : undefined}
            aria-label="Search instruments"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
        />
        {/* A press on one of them leaves the focus where it is. */}
        <ul ref={listRef} id={id} role="listbox" aria-label={`${node.id}: choose an instrument`} onMouseDown={(event) => event.preventDefault()}>
            {rows.map((row, i) => <li
                key={row.key}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === playing}
                className={i === at ? 'is-pointed' : undefined}
                onPointerMove={() => { if (i !== at) setPointed({ query, at: i }); }}
                // Chosen by hand, the keys are the song's again: Space plays it, and undo takes this one back.
                onClick={() => { searchRef.current?.blur(); choose(i); }}
            >
                <span className="core-voice-picker__picture"><KindToy kind={kinds?.get(row.kind)} lively={i === at} /></span>
                <span>{row.label}</span>
            </li>)}
        </ul>
        {rows.length === 0 && <p className="core-voice-picker__empty">No match</p>}
    </div>;
}
