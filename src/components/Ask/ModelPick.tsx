/**
 * The model of the assistant: what it is, and under it, once it is pressed,
 * all there are to take, found by typing. There may be dozens.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { IconCheck, IconChevronDown, Spinner } from '@openjammer/oj-ui';
import { modelName, modelsOf, askProgram, type Account, type OwnProgram } from '../../ai/ask/account';
import { lookForModels, useModels } from '../../ai/assistant/models';
import { programOf } from '../../ai/assistant/programs';
import { hears } from '../../ai/voice/ear';
import { fits } from './fits';

export function ModelPick({ account }: { account: Account }) {
    const service = account.service as OwnProgram;
    const program = programOf(service)!;
    useModels((state) => state.of[program]);
    const looking = useModels((state) => state.looking.has(program));
    const [open, setOpen] = useState(false);
    const [words, setWords] = useState('');
    const [at, setAt] = useState(0);
    const list = useId();
    const head = useRef<HTMLButtonElement>(null);
    useEffect(() => void lookForModels(program), [program]);
    const models = modelsOf(service);
    const shown = useMemo(() => models.filter(({ id, name, about = '' }) => fits(words, `${id} ${name} ${about}`)), [models, words]);
    if (!models.length && !looking) return null;

    const show = (on: boolean) => {
        setOpen(on);
        setWords('');
        setAt(Math.max(0, models.findIndex(({ id }) => id === account.model)));
        if (!on) head.current?.focus({ preventScroll: true });
    };
    const take = (id: string) => {
        if (id !== account.model) askProgram(service, id);
        show(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (step && shown.length) setAt((at + step + shown.length) % shown.length);
        else if (event.key === 'Enter' && shown[at]) take(shown[at].id);
        else if (event.key === 'Escape') show(false);
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
    return (
        <div className="model-pick">
            <button ref={head} type="button" className="model-pick__head" aria-expanded={open} aria-label={`Model: ${modelName(account)}`} onClick={() => show(!open)}>
                <span>{modelName(account)}</span>
                {looking ? <Spinner size={13} /> : <IconChevronDown size={13} aria-hidden="true" />}
            </button>
            {open && (
                <>
                    <input
                        autoFocus
                        className="ask-who__key"
                        type="text"
                        role="combobox"
                        aria-expanded
                        aria-controls={list}
                        aria-activedescendant={shown[at] ? `${list}-${at}` : undefined}
                        aria-label="Find a model"
                        placeholder="Find a model"
                        value={words}
                        onChange={(event) => {
                            setWords(event.target.value);
                            setAt(0);
                        }}
                        onKeyDown={onKeyDown}
                    />
                    <ul id={list} className="model-pick__list oj-scroll" role="listbox" aria-label="Models">
                        {shown.map((model, n) => (
                            <li
                                key={model.id}
                                id={`${list}-${n}`}
                                role="option"
                                aria-selected={n === at}
                                ref={n === at ? (row) => row?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                                onPointerMove={() => n !== at && setAt(n)}
                                onClick={() => take(model.id)}
                            >
                                <span>{model.name}</span>
                                {model.id === account.model && <IconCheck size={13} aria-label="chosen" />}
                                <small>{hears({ ...account, model: model.id }) ? 'Hears your voice itself' : model.about}</small>
                            </li>
                        ))}
                        {!shown.length && <li className="model-pick__none">No match</li>}
                    </ul>
                </>
            )}
        </div>
    );
}
