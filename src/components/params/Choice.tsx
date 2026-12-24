/**
 * A value that chooses, as the control it is: a switch for off and on, the
 * choices side by side where they are few and have pictures or short words, or are lengths of a beat,
 * a menu for more. The words come from the kind (`choices=` in its `kind.oj`).
 */

import type { ReactNode } from 'react';
import { SegmentedControl, Select, Toggle, type HintEntry } from '@openjammer/oj-ui';
import { isSwitch, portWords } from '../../core/portWords';
import { allLengths, allPictured, CHOICE_PATHS, LENGTHS } from './choicePaths';
import './Choice.css';

/** How many stand side by side, and how many letters they may have in all. */
const SIDE_BY_SIDE = 4;
const LETTERS = 16;

const ChoiceGlyph = ({ word, name }: { word: string; name: string }) =>
    <svg className="choice__glyph" viewBox="0 0 22 20" width="22" height="20" role="img" aria-label={name}><path d={CHOICE_PATHS[word]} /></svg>;

interface ChoiceProps {
    /** What the input is called on the card. */
    label: string;
    /** The control's accessible name. */
    name: string;
    words: readonly string[];
    /** The word chosen. One the list lacks stays chosen. */
    value: string;
    onChange: (word: string) => void;
    /** A cable chooses: shown, and not to be changed by hand. */
    driven?: boolean;
    socket?: ReactNode;
    hint?: HintEntry;
    /** The words are another program's, shown as it writes them. */
    verbatim?: boolean;
}

export function Choice({ label, name, words, value, onChange, driven = false, socket, hint, verbatim = false }: ChoiceProps) {
    const say = (word: string) => (verbatim ? word : portWords(word));
    if (isSwitch(words)) {
        return <div className="choice" onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepSpace}>
            {socket}
            <Toggle label={label} checked={value === 'on'} driven={driven} hint={hint} onChange={(on) => onChange(on ? 'on' : 'off')} />
        </div>;
    }
    const pictured = !verbatim && allPictured(words);
    const lengths = !verbatim && allLengths(words);
    const beside = words.includes(value) && (lengths || (words.length <= SIDE_BY_SIDE && (pictured || words.join('').length <= LETTERS)));
    if (beside) {
        return <div className="choice" onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepSpace}>
            {socket}
            <SegmentedControl
                aria-label={name}
                value={value}
                disabled={driven}
                onChange={onChange}
                options={words.map((word) => ({ value: word, hint: { hint: `${label}: ${say(word).toLowerCase()}` }, label: pictured ? <ChoiceGlyph word={word} name={say(word)} /> : lengths ? <span role="img" aria-label={say(word)}>{LENGTHS[word]}</span> : say(word) }))}
            />
        </div>;
    }
    return <label className="choice" onMouseDown={(event) => event.stopPropagation()}>
        {socket}
        <span className="choice__name">{label}</span>
        <Select aria-label={name} value={value} disabled={driven} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => event.stopPropagation()}>
            {[...new Set([value, ...words])].map((word) => <option key={word} value={word}>{words.includes(word) ? say(word) : word}</option>)}
        </Select>
    </label>;
}

/** Space and Enter flip what has the focus, and do not play the song. */
function keepSpace(event: React.KeyboardEvent) {
    if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
}
