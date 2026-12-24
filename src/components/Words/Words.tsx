/**
 * Inside a card of words: all of them as large as the screen, to sing from
 * with a guitar in both hands. The line that is sung is lit and the next ones
 * stand below it. While the song stands, a line that is pressed is where it
 * goes on from; while tapping along, each press is the start of the next line.
 */

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Hint, Textarea } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import { transportRolling, useCoreTransport } from '../../core/coreTransport';
import { CORE_DRIVEN_KEY } from '../../core/nodeKeys';
import { unquoteText } from '../../core/protocol';
import { useCoreValue } from '../../core/useCoreValue';
import { pressLine, startTapping, stepLine, stepOut, stopTapping, timeOfWords, useWordsOpen } from '../../core/wordsOpen';
import { leaveWords } from '../../core/wordsStay';
import { pressSpace } from '../../core/toggleTransport';
import { HINTS } from '../../hints';
import { HISTORY_ENTRIES } from '../../keymap/history';
import { useBindingSet } from '../../keymap/useKeymap';
import type { BindingSet } from '../../keymap/types';
import { isSung, readWords, withChordsIn, type WordLine } from '../../song/words';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { usePressedBy } from '../Shell/usePressedBy';
import './Words.css';

/** Where the line that is sung stands, as a part of the height: what comes is worth more room than what was. */
const EYE = 0.36;

const does = (run: () => unknown) => () => {
    void run();
    return true;
};
const once = (event: KeyboardEvent) => !event.repeat;

const KEYS: BindingSet = {
    id: 'words', scope: 'surface', surface: 'words',
    entries: [
        ...HISTORY_ENTRIES,
        { actionId: 'words.out', defaultBinding: { key: 'Escape' }, run: does(stepOut) },
        { actionId: 'canvas.exitLevel', run: does(stepOut) },
        { actionId: 'canvas.transport', guard: once, run: does(pressSpace) },
        { actionId: 'words.next', defaultBinding: { key: 'ArrowDown' }, run: does(() => stepLine(1)) },
        { actionId: 'words.enter', defaultBinding: { key: 'Enter' }, guard: once, run: does(() => stepLine(1)) },
        { actionId: 'words.back', defaultBinding: { key: 'ArrowUp' }, run: does(() => stepLine(-1)) },
    ],
};

export default function Words() {
    const node = useGraphStore((state) => state.nodes.get(useUiViewStore.getState().wordsNodeId ?? ''));
    // Its card is gone, here or by another hand: back to the canvas.
    useEffect(() => {
        if (!node) leaveWords();
    }, [node]);
    return node ? <Sheet key={node.id} node={node} /> : null;
}

/** The words of a line, with the chords and what else is noted above them. */
function Sung({ line: { words, above } }: { line: WordLine }) {
    if (!above.length) return words;
    return <>
        {words.slice(0, above[0]!.at)}
        {above.map(({ at, says }, n) => <span key={n} data-above={says}>{words.slice(at, above[n + 1]?.at)}</span>)}
    </>;
}

function Sheet({ node }: { node: GraphNode }) {
    const data = node.data as Record<string, unknown>;
    const from = ((data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>).lyrics;
    const wired = unquoteText(useCoreValue(from ?? null) ?? '');
    const written = typeof data.lyrics === 'string' ? data.lyrics : '';
    const tapping = useWordsOpen((state) => state.tapping);
    const held = useWordsOpen((state) => state.held);
    const rolling = useCoreTransport(transportRolling);
    const timed = useCoreTransport((state) => state.node !== null);
    const bpm = useCoreTransport((state) => state.status?.bpm ?? 120);
    const pad = usePressedBy().line;

    const text = tapping?.text ?? (from ? wired : written);
    const lines = useMemo(() => readWords(text, timeOfWords(data, bpm)), [text, data, bpm]);
    const sung = Number(useCoreValue(`${node.id}.row`) ?? 0) - 1;
    const lit = tapping ? tapping.last ?? -1 : held ?? sung;

    const sheet = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => (sheet.current?.querySelector('textarea') ?? sheet.current)?.focus({ preventScroll: true }), []);
    // It goes along line by line. A hand that moved it is left alone until the next one.
    const eye = lit >= 0 ? lit : tapping?.next ?? -1;
    const came = useRef(false);
    useLayoutEffect(() => {
        const line = sheet.current?.querySelector<HTMLElement>(`[data-row="${eye}"]`);
        if (!line || !sheet.current) return;
        const still = !came.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        came.current = true;
        sheet.current.scrollTo?.({ top: line.offsetTop + line.offsetHeight / 2 - sheet.current.clientHeight * EYE, behavior: still ? 'auto' : 'smooth' });
    }, [eye]);

    // The song stops, or these words are closed: what was tapped until then is kept.
    const rolled = useRef(false);
    useEffect(() => {
        if (rolled.current && !rolling) stopTapping();
        rolled.current = rolling;
    }, [rolling]);
    useEffect(() => stopTapping, []);

    useBindingSet(KEYS);

    const empty = !from && !written.trim();
    return <div className={`words${tapping ? ' is-tapping' : ''}`} data-surface-root="words">
        <div
            ref={sheet}
            className="words__sheet"
            tabIndex={-1}
            aria-label="Words"
            onClick={() => { if (tapping) void stepLine(1); }}
        >
            {empty ? <Textarea
                className="words__first"
                aria-label="Words"
                spellCheck={false}
                placeholder="Paste the words here"
                onBlur={(event) => {
                    const { value } = event.target;
                    if (value.trim()) useGraphStore.getState().updateNodeData<NodeData>(node.id, { lyrics: withChordsIn(value) });
                }}
                onPaste={(event) => {
                    // They are there at once, with nothing more to press.
                    const field = event.currentTarget;
                    if (!field.value) requestAnimationFrame(() => field.blur());
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) event.currentTarget.blur();
                    event.stopPropagation();
                }}
            /> : lines.map((line) => (isSung(line) ? <button
                type="button"
                key={line.row}
                tabIndex={-1}
                className="words__line"
                data-row={line.row}
                data-lit={line.row === lit || undefined}
                data-next={line.row === tapping?.next || undefined}
                aria-current={line.row === lit || undefined}
                onClick={(event) => {
                    event.stopPropagation();
                    pressLine(line.row);
                    sheet.current?.focus({ preventScroll: true });
                }}
            ><Sung line={line} /></button> : <p key={line.row} className={line.note ? 'words__note' : 'words__pause'}>{line.words}</p>))}
        </div>
        {!empty && !from && <Hint {...(timed ? HINTS.wordsTap : HINTS.wordsNext)} keys={pad}>
            <button
                type="button"
                className="words__tap"
                aria-pressed={timed ? tapping !== null : undefined}
                data-press="line"
                onClick={() => {
                    if (!timed) void stepLine(1);
                    else if (tapping) stopTapping();
                    else void startTapping();
                    sheet.current?.focus({ preventScroll: true });
                }}
            >{!timed ? 'Next line' : tapping ? 'Done' : 'Tap along'}</button>
        </Hint>}
    </div>;
}
