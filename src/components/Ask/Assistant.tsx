/**
 * The assistant of the person: what it runs on, how far it may reach, and
 * what it knows of them. It is one and the same whatever it runs on
 * (`ai/memory.ts`), so that is a switch here and nothing to sign in to.
 */

import { useEffect, useState } from 'react';
import { Button, IconButton, IconClose, SegmentedControl, Toggle } from '@openjammer/oj-ui';
import { askProgram, CHOICE, MODEL_NAMES, type Account, type OwnProgram } from '../../ai/ask/account';
import { NAMES, serviceOf } from '../../ai/assistant/programs';
import { actUnasked, openjammerAlone, pickFolder, useReach, type Program } from '../../ai/assistant/shell';
import { forget, recall, useMemory } from '../../ai/memory';
import { useAskStore } from '../../store/askStore';

const REACH = [
    { value: 'alone', label: 'Openjammer only', hint: { hint: 'It can do all there is here', explain: 'It changes the patch, the song and your devices, writes nodes and looks things up on the web. It sees no file of yours and runs nothing.' } },
    { value: 'folder', label: 'My computer', hint: { hint: 'It works in a folder of yours too', explain: 'You pick the folder. It reads the instructions, skills and tools you have there, and can run commands as you.' } },
] as const;

/** What a model is good for, where that decides which one to take. */
const GOOD_FOR: Readonly<Record<string, string>> = {
    'gpt-6.3-astra': 'It hears your voice itself.',
    'gpt-6.2-sol': 'It reads what you said.',
    'gemini-4-neon-low': 'It hears your voice itself, and answers soonest.',
    'gemini-4-neon-medium': 'It hears your voice itself, and thinks a little first.',
    'gemini-4-neon-high': 'It hears your voice itself, and thinks longest.',
};

export function Assistant({ account, here, onWrong }: { account: Account; here: readonly Program[]; onWrong: (why: string) => void }) {
    const { folder, unasked } = useReach();
    const does = (what: Promise<unknown>) => {
        onWrong('');
        // The one that waits was started with what it could do before.
        what.then(() => useAskStore.getState().ready()).catch((error: unknown) => onWrong(error instanceof Error ? error.message : String(error)));
    };
    const service = account.service as OwnProgram;
    const models = CHOICE[service];
    return (
        <>
            {here.length > 1 && (
                <SegmentedControl<OwnProgram>
                    aria-label="What it runs on"
                    value={service}
                    options={here.map((program) => ({
                        value: serviceOf(program),
                        label: NAMES[program],
                        hint: { hint: 'On what you pay for it already', explain: `Your own ${NAMES[program]}, signed in as you are there. What your assistant knows of you goes with it.` },
                    }))}
                    onChange={(to) => to !== service && askProgram(to)}
                />
            )}
            {models && (
                <SegmentedControl
                    aria-label="Model"
                    value={account.model}
                    options={models.map((model) => ({ value: model, label: MODEL_NAMES[model] ?? model, hint: GOOD_FOR[model] ? { hint: GOOD_FOR[model] } : undefined }))}
                    onChange={(model) => askProgram(service, model)}
                />
            )}
            <SegmentedControl aria-label="How far it may reach" value={folder ? 'folder' : 'alone'} options={[...REACH]} onChange={(to) => does(to === 'folder' ? pickFolder() : openjammerAlone())} />
            {folder && (
                <>
                    <div className="ask-who__account">
                        <small className="ask-who__folder" title={folder}>
                            <bdi>{folder}</bdi>
                        </small>
                        <Button variant="ghost" onClick={() => does(pickFolder())}>
                            Change
                        </Button>
                    </div>
                    <Toggle checked={unasked} onChange={(on) => does(actUnasked(on))} label="Act without asking" description={unasked ? 'It runs commands and changes files as you.' : 'You are asked here before it does something on your computer.'} />
                </>
            )}
            <Known onWrong={onWrong} />
        </>
    );
}

/** What it learnt of the person, each to be forgotten with one press. */
function Known({ onWrong }: { onWrong: (why: string) => void }) {
    const notes = useMemory((state) => state.notes);
    const [open, setOpen] = useState(false);
    const failed = (error: unknown) => onWrong(error instanceof Error ? error.message : String(error));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, as the panel opens
    useEffect(() => void recall().catch(failed), []);
    return (
        <div className="ask-known">
            <button type="button" className="ask-known__head" aria-expanded={open} onClick={() => setOpen(!open)}>
                <span>What it knows of you</span>{' '}
                <span className="ask-known__count">{notes.length || 'Nothing yet'}</span>
            </button>
            {open && !notes.length && <p className="ask-known__none">Tell it how you like things, or take back what it got wrong. It remembers.</p>}
            {open && notes.length > 0 && (
                <ul className="ask-known__notes oj-scroll">
                    {notes.map((note) => (
                        <li key={`${note.about} ${note.text}`}>
                            <span>{note.text}</span>
                            <IconButton label="Forget" onClick={() => void forget(note).catch(failed)}>
                                <IconClose />
                            </IconButton>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
