/** The person's own Claude Code, Codex or Pi, once it does the asking: which model, and how far it may reach. */

import { Button, SegmentedControl, Select, Toggle } from '@openjammer/oj-ui';
import { askProgram, CHOICE, SERVICE_NAMES, signOut, type Account } from '../../ai/ask/account';
import { useAskStore } from '../../store/askStore';
import { actUnasked, openjammerAlone, pickFolder, useReach } from '../../ai/assistant/shell';

const REACH = [
    { value: 'alone', label: 'Openjammer only', hint: { hint: 'It can do all there is here', explain: 'It changes the patch, the song and your devices, writes nodes and looks things up on the web. It sees no file of yours and runs nothing.' } },
    { value: 'folder', label: 'My computer', hint: { hint: 'It works in a folder of yours too', explain: 'You pick the folder. It reads the instructions, skills and tools you have there, and can run commands as you.' } },
] as const;

export function Assistant({ account, onWrong }: { account: Account; onWrong: (why: string) => void }) {
    const { folder, unasked } = useReach();
    const does = (what: Promise<unknown>) => {
        onWrong('');
        // The one that waits was started with what it could do before.
        what.then(() => useAskStore.getState().ready()).catch((error: unknown) => onWrong(error instanceof Error ? error.message : String(error)));
    };
    const models = CHOICE[account.service];
    return (
        <>
            <div className="ask-who__account">
                <span>{SERVICE_NAMES[account.service]}</span>
                {models ? (
                    <Select aria-label="Model" value={account.model} onChange={(event) => askProgram(account.service as 'claudecode' | 'codex', event.target.value)}>
                        {models.map((model) => (
                            <option key={model}>{model}</option>
                        ))}
                    </Select>
                ) : (
                    <small />
                )}
                <Button variant="ghost" onClick={() => void signOut()}>
                    Use another
                </Button>
            </div>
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
        </>
    );
}
