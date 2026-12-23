/**
 * The picker on an instrument's card (`instrument.*`, `audio.voice`,
 * `audio.drums`, `audio.soundfont`): the name of what it plays is a button, and pressing it
 * opens a search and a list grouped by family, on the shared `Menu` (roving Arrow, Home and End focus, Escape).
 *
 * A row makes the node that instrument (`playInstrument`), or sets a font's
 * `bank` and `preset` (`coreInstruments.ts`), as one step of undo. The list opens inside the card rather than over the canvas, so it
 * pans and zooms with the node and is never cut off by its edge.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Hint, Input, Menu, MenuCategory, MenuItem } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import { choiceOf, instrumentRows, isCurrent, soundfontRows, type PickerGroup, type PickerRow } from '../../core/coreInstruments';
import { playInstrument } from '../../core/names';
import { useModalKeymap } from '../../keymap/useKeymap';
import { useGraphStore } from '../../store/graphStore';
import { playedBy, playedName } from './playedBy';
import './CoreVoicePicker.css';

/** The picker of an instrument or a SoundFont node. */
export function VoicePicker({ node, kind }: { node: GraphNode; kind: string }) {
    const font = kind === 'audio.soundfont';
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const ports = font ? ['bank', 'preset'] : ['family'];
    const wired = ports.filter((port) => port in driven);
    const values = playedBy(node, kind);
    const name = playedName(node, kind);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const searchRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    // While the list is open it owns the keyboard: no canvas letter (a note in play mode) fires.
    useModalKeymap(`voice-picker-${node.id}`, open);
    useEffect(() => {
        if (open) searchRef.current?.focus();
    }, [open]);
    // A press anywhere else closes it, so the canvas and its shortcuts are the player's again.
    useEffect(() => {
        if (!open) return undefined;
        const away = (event: PointerEvent) => {
            if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) {
                setOpen(false);
                setQuery('');
            }
        };
        document.addEventListener('pointerdown', away, true);
        return () => document.removeEventListener('pointerdown', away, true);
    }, [open]);
    const groups: PickerGroup[] = useMemo(() => (font ? soundfontRows(query) : instrumentRows(query)), [font, query]);
    const close = () => {
        setOpen(false);
        setQuery('');
    };
    // Escape and a choice hand focus back to the button, so the keyboard stays where it was.
    const closeHere = () => {
        close();
        buttonRef.current?.focus();
    };
    const choose = ({ choice, sets }: PickerRow) => {
        if (choice) void playInstrument(node.id, choice);
        else updateNodeData<NodeData>(node.id, { ...sets });
        closeHere();
    };
    const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
            event.preventDefault();
            closeHere();
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            listRef.current?.querySelector<HTMLElement>('.oj-menu-item:not([aria-disabled="true"])')?.focus();
        }
    };
    return <div ref={rootRef} className="core-voice-picker" onMouseDown={(event) => event.stopPropagation()} onBlur={(event) => {
        // Focus that moves out of the picker (Tab, or a click on something focusable) closes it too.
        if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
    }} onKeyDown={(event) => {
        // Space and Enter press what has focus here; they are not the canvas's.
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    }}>
        <Hint
            hint={wired.length ? `${wired.join(' and ')} ${wired.length > 1 ? 'are' : 'is'} driven by ${wired.map((port) => driven[port]).join(', ')}` : 'Choose what it plays'}
            explain={wired.length || !font ? undefined : 'General MIDI names; a font of its own may keep other presets, set by number in More.'}
        ><button
            ref={buttonRef}
            type="button"
            className="core-voice-picker__name"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`${node.id} plays ${name}: choose an instrument`}
            // A row sets every port at once, so a wire on any of them leaves the choice to the wire.
            disabled={wired.length > 0}
            onClick={() => (open ? close() : setOpen(true))}
        >
            <span className="core-voice-picker__label">{name}</span>
            <span className="core-voice-picker__caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button></Hint>
        {open && <div className="core-voice-picker__panel">
            <Input
                ref={searchRef}
                className="core-voice-picker__search"
                placeholder="Search instruments…"
                aria-label="Search instruments"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={searchKeys}
            />
            <div className="core-voice-picker__list" ref={listRef}>
                {groups.length === 0
                    ? <p className="core-voice-picker__empty">No match</p>
                    : <Menu ariaLabel={`${node.id}: choose an instrument`} onEscape={closeHere}>
                        {groups.flatMap((group) => [
                            <MenuCategory key={`cat-${group.label}`} label={group.label} />,
                            ...group.rows.map((row) => {
                                const current = row.choice ? row.choice === choiceOf(kind, values.family) : isCurrent(row, values);
                                return <MenuItem
                                    key={row.key}
                                    className={`core-voice-picker__item${current ? ' is-current' : ''}`}
                                    aria-current={current || undefined}
                                    label={<span className="core-voice-picker__row"><span>{row.label}</span>{row.hint && <span className="core-voice-picker__hint">{row.hint}</span>}</span>}
                                    onSelect={() => choose(row)}
                                />;
                            }),
                        ])}
                    </Menu>}
            </div>
        </div>}
    </div>;
}
