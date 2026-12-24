/**
 * The card of `text.lyrics`: the words of the song, to write and paste, with
 * the line that is sung now lit. While nobody writes, the sheet moves along
 * with the song, as a singer's does.
 */

import { useEffect, useRef, useState } from 'react';
import { Hint, Textarea } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { unquoteText } from '../../../core/protocol';
import { useCoreValue } from '../../../core/useCoreValue';
import { HINTS } from '../../../hints';
import { useScrollCapture } from '../../../hooks/useScrollCapture';
import { withChordsIn } from '../../../song/words';
import { useGraphStore } from '../../../store/graphStore';
import { useSocket } from '../sockets';
import './text.lyrics.css';

export default function LyricsPanel({ node }: { node: GraphNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const from = ((data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>).lyrics;
    const wired = unquoteText(useCoreValue(from ?? null) ?? '');
    const value = from ? wired : typeof data.lyrics === 'string' ? data.lyrics : '';
    const [draft, setDraft] = useState(value);
    // What the engine holds changed (an undo, another client): the field follows.
    const [held, setHeld] = useState(value);
    if (held !== value) {
        setHeld(value);
        setDraft(value);
    }
    /** The line that is sung, counted from 0; -1 while none is. */
    const sung = Number(useCoreValue(`${node.id}.row`) ?? 0) - 1;

    const field = useRef<HTMLTextAreaElement>(null);
    const under = useRef<HTMLDivElement>(null);
    const writes = useRef(false);
    useEffect(() => {
        const line = under.current?.children[sung] as HTMLElement | undefined;
        if (!line || !field.current || writes.current) return;
        const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        field.current.scrollTo({ top: line.offsetTop - (field.current.clientHeight - line.offsetHeight) / 2, behavior: still ? 'auto' : 'smooth' });
    }, [sung]);
    // The wheel moves the sheet, not the canvas under it.
    const { ref: wheel } = useScrollCapture<HTMLDivElement>({ capture: false });
    const socket = useSocket('lyrics');

    return <div className="core-lyrics" data-core-live-panel="text.lyrics" onMouseDown={(event) => event.stopPropagation()}>
        {socket}
        <div ref={wheel} className="core-lyrics__sheet">
            <div ref={under} className="core-lyrics__under" aria-hidden="true">
                {draft.split('\n').map((line, n) => <div key={n} data-sung={(n === sung && draft === value) || undefined}>{line || ' '}</div>)}
            </div>
            <Hint {...HINTS.lyrics}>
                <Textarea
                    ref={field}
                    className="core-lyrics__field"
                    aria-label={`${node.id} lyrics`}
                    placeholder={'[1] First line\n[3] Second line'}
                    spellCheck={false}
                    rows={8}
                    value={draft}
                    readOnly={Boolean(from)}
                    onChange={(event) => setDraft(event.target.value)}
                    onScroll={(event) => {
                        if (under.current) under.current.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`;
                    }}
                    onFocus={() => { writes.current = true; }}
                    onBlur={() => {
                        writes.current = false;
                        const lyrics = withChordsIn(draft);
                        setDraft(lyrics);
                        if (lyrics !== value) updateNodeData<NodeData>(node.id, { lyrics });
                    }}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) event.currentTarget.blur();
                        // Typing is not playing: keys stay in the field.
                        event.stopPropagation();
                    }}
                />
            </Hint>
        </div>
    </div>;
}
