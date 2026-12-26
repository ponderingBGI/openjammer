/** Who does the asking: an account of the person's, or the agent they use already. */

import { Button, dismissHint, Hint } from '@openjammer/oj-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NAMES, programOf, serviceOf } from '../../ai/assistant/programs';
import { lookForAssistants, type Program } from '../../ai/assistant/shell';
import { accountFrom, askProgram, CHATGPT_USAGE, SERVICE_NAMES, signIn, signInAtOpenRouter, signInWithChatGpt, signOut, useAccount } from '../../ai/ask/account';
import { lookForAgents, stop, useDoor } from '../../ai/door';
import { getInvoke, isTauri, openExternal } from '../../ai/tauri';
import { useAskStore } from '../../store/askStore';
import { Assistant } from './Assistant';
import { Strand } from './Strand';

/** `inside`: it stands in the settings under its own name, and not in a field of its own. */
export function Who({ onDone, inside = false }: { onDone: () => void; inside?: boolean }) {
    const account = useAccount((state) => state.account);
    const held = useAskStore((state) => state.held);
    const [away, setAway] = useState<AbortController | null>(null);
    /** The first time a ChatGPT plan pays, the person is told once, while their ask is on its way already. */
    const [welcome, setWelcome] = useState(false);
    const [pasted, setPasted] = useState('');
    const [wrong, setWrong] = useState('');
    // In the desktop app the code OpenRouter shows is pasted here: a browser cannot come back to the app.
    const [typed, setTyped] = useState<{ code: (code: string) => void } | null>(null);
    useEffect(() => () => away?.abort(), [away]);
    const agents = useDoor((state) => state.agents);
    const [own, setOwn] = useState(false);
    /** Another account than a program on this computer is looked for. */
    const [another, setAnother] = useState(false);
    /** The programs of the person's that are on this computer. */
    const [here, setHere] = useState<readonly Program[]>([]);
    useEffect(() => void lookForAssistants().then(({ here }) => setHere(here), () => {}), []);
    const first = useRef<HTMLButtonElement>(null);
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        // The keys go with it, Escape above all, wherever it was opened from.
        (first.current ?? root.current)?.focus({ preventScroll: true });
        // Nobody asked what the button is: it was reached by itself.
        dismissHint();
    }, []);

    const go = (way: (signal: AbortSignal) => Promise<void>) => {
        const away = new AbortController();
        setAway(away);
        setTyped(null);
        setWrong('');
        way(away.signal).catch((error: unknown) => {
            if (away.signal.aborted) return;
            setAway(null);
            setTyped(null);
            // The desktop side says why in a sentence of its own.
            setWrong(error instanceof Error ? error.message : typeof error === 'string' ? error : 'That did not work.');
        });
    };
    const openRouter = async (signal: AbortSignal) => {
        const code = isTauri() ? new Promise<string>((resolve) => setTyped({ code: resolve })) : undefined;
        signIn(await signInAtOpenRouter(signal, code));
        onDone();
    };
    const chatGpt = async (signal: AbortSignal) => {
        const { account, first } = await signInWithChatGpt(signal);
        setAway(null);
        setWelcome(first);
        signIn(account);
        if (!first) onDone();
    };
    const paste = (text: string) => {
        setPasted(text);
        setWrong('');
        if (typed && text.trim()) return typed.code(text);
        const found = accountFrom(text);
        if (!found) return;
        // A server of one's own is an address and a model, typed: it is taken with Enter.
        if (found.service === 'own') return;
        signIn(found);
        onDone();
    };

    // It is there: the settings stay open, on who is there now.
    if (own) return <OwnAgent onDone={() => { setOwn(false); onDone(); }} />;
    const waiting = away !== null && !typed;
    const program = account ? programOf(account.service) : undefined;
    /** The ways that are no program on this computer: shown at once where there is none. */
    const others = another || !here.length;
    let body: ReactNode;
    if (account && welcome) {
        body = (
            <Button variant="primary" onClick={onDone} hint={{ hint: 'Manage it in ChatGPT', explain: 'What you ask for here counts towards your ChatGPT plan. In the settings of ChatGPT you see how much, and set a limit.' }}>
                Got it
            </Button>
        );
    } else if (account && program && !another) {
        body = <Assistant account={account} here={here} onWrong={setWrong} />;
    } else if (account && !program) {
        body = (
            <div className="ask-who__account">
                <span>{SERVICE_NAMES[account.service]}</span>
                <small>{account.model}</small>
                {account.service === 'chatgpt' && (
                    <Button variant="ghost" onClick={() => void openExternal(CHATGPT_USAGE)}>
                        Manage usage
                    </Button>
                )}
                <Button variant="ghost" onClick={() => void signOut().catch((error: unknown) => setWrong(String(error)))}>
                    Sign out
                </Button>
            </div>
        );
    } else {
        body = (
            <>
                {!another && here.map((program, place) => (
                    <Button
                        key={program}
                        variant={place ? 'ghost' : 'primary'}
                        onClick={() => {
                            askProgram(serviceOf(program));
                            if (held) onDone();
                        }}
                        hint={{ hint: 'On what you pay for it already', explain: `Runs the ${NAMES[program]} on this computer, signed in as you are there. It gets the tools of Openjammer, and nothing of your computer unless you say so.` }}
                    >
                        {`Use my ${NAMES[program]}`}
                    </Button>
                ))}
                {others && isTauri() && (
                    <Button variant={here.length ? 'ghost' : 'primary'} onClick={() => go(chatGpt)} disabled={waiting} ref={first} hint={{ hint: 'The plan you have pays', explain: 'Opens ChatGPT in your browser. You say yes there and come back. What you ask for here then counts towards your ChatGPT plan.' }}>
                        {waiting ? 'Say yes in your browser' : 'Continue with ChatGPT'}
                    </Button>
                )}
                {others && <Button variant={isTauri() ? 'ghost' : 'primary'} onClick={() => go(openRouter)} disabled={waiting} hint={{ hint: 'Claude, GPT, Gemini and more', explain: 'Opens OpenRouter, where one account pays for Claude, GPT, Gemini and many others. You say yes there and come back.' }}
                    ref={isTauri() ? undefined : first}
                >
                    {waiting && !isTauri() ? 'Say yes in the other window' : 'Sign in with OpenRouter'}
                </Button>}
                {others && <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        const found = accountFrom(pasted);
                        if (!found) return setWrong('That is no key I know.');
                        signIn(found);
                        onDone();
                    }}
                >
                    <input type="text" name="username" autoComplete="username" value="Openjammer" readOnly hidden />
                    <Hint hint="Claude, OpenAI or OpenRouter" explain="A key from Claude, OpenAI or OpenRouter, or the address and model of a server of your own. It stays in this window and goes only to that service.">
                    <input
                        type="password"
                        name="password"
                        autoComplete="current-password"
                        className="ask-who__key"
                        placeholder={typed ? 'paste the code' : 'or paste a key'}
                        aria-label={typed ? 'The code from OpenRouter' : 'A key from Claude, OpenAI or OpenRouter'}
                        value={pasted}
                        onChange={(event) => paste(event.target.value)}
                    />
                    </Hint>
                </form>}
            </>
        );
    }
    return (
        <div ref={root} className={`ask-who${inside ? ' is-inside' : ''}`} tabIndex={-1}>
            {(!inside || welcome || held) && <div className="ask-who__held">
                <Strand mood={waiting ? 'working' : 'still'} />
                <span>{welcome ? 'You’re using your ChatGPT plan' : (held?.words ?? 'Your assistant')}</span>
            </div>}
            {(wrong || held?.why) && (
                <p className="ask-who__wrong" role="alert">
                    {wrong || held?.why}
                </p>
            )}
            {body}
            {agents.map(({ port, name }) => (
                <div key={port} className="ask-who__account">
                    <span>{name}</span>
                    <small />
                    <Button variant="ghost" onClick={() => stop(port)}>
                        Stop
                    </Button>
                </div>
            ))}
            {others && !agents.length && !welcome && (!program || another) && (
                <Button variant="ghost" onClick={() => setOwn(true)} hint={{ hint: 'Claude Desktop, Claude Code, Codex', explain: 'An agent you use already works in this patch, on the subscription you have with it. You talk to it there, and see it work here.' }}>
                    Ask from my agent’s own window
                </Button>
            )}
            {another && program && (
                <Button variant="ghost" onClick={() => void signOut().then(() => setAnother(false))}>
                    Turn it off
                </Button>
            )}
            {here.length > 0 && !welcome && (!account || program) && (
                <Button variant="ghost" className="ask-who__other" onClick={() => setAnother(!another)}>
                    {another ? 'Back' : 'Use an account or a key'}
                </Button>
            )}
        </div>
    );
}

/** What a terminal starts: the desktop app hands over the program it carries, and a page serves it. */
async function agentLine(): Promise<string> {
    const invoke = getInvoke();
    return invoke ? `node "${String(await invoke('agent_program'))}"` : `npx -y ${window.location.origin}/agent/openjammer-agent.tgz`;
}
const IN_A_TERMINAL = { 'Claude Code': 'claude', Codex: 'codex' } as const;

/** Bring in the agent the person uses already. Once it runs, the question about it is asked at the pebble. */
function OwnAgent({ onDone }: { onDone: () => void }) {
    const { state, blocked } = useDoor();
    const [copied, setCopied] = useState('');
    const [wrong, setWrong] = useState('');
    useEffect(lookForAgents, []);
    const found = state === 'asking' || state === 'open';
    useEffect(() => {
        if (found) onDone();
    }, [found, onDone]);
    const failed = (error: unknown) => setWrong(error instanceof Error ? error.message : String(error));
    // Known before the click: some browsers let a click copy only at once.
    const [start, setStart] = useState('');
    useEffect(() => void agentLine().then(setStart, failed), []);
    const copy = async (name: keyof typeof IN_A_TERMINAL) => {
        await navigator.clipboard.writeText(`${IN_A_TERMINAL[name]} mcp add openjammer -- ${start}`);
        setCopied(name);
    };
    const add = async () => {
        const invoke = getInvoke();
        await (invoke ? invoke('agent_extension_open') : openExternal(`${window.location.origin}/agent/openjammer.mcpb`));
    };
    return (
        <div className="ask-who">
            <div className="ask-who__held">
                <Strand mood="working" />
                <span>Waiting for your agent</span>
            </div>
            {blocked && (
                <p className="ask-who__wrong" role="alert">
                    Your browser keeps this page from reaching it. Allow it in the settings for this site.
                </p>
            )}
            {wrong && (
                <p className="ask-who__wrong" role="alert">
                    {wrong}
                </p>
            )}
            <Button variant="primary" onClick={() => void add().catch(failed)} hint={{ hint: isTauri() ? 'Say yes in Claude Desktop' : 'Open the file once', explain: 'A small extension. Open it, say yes in Claude Desktop, and ask Claude for something here.' }}>
                Add to Claude Desktop
            </Button>
            {(Object.keys(IN_A_TERMINAL) as (keyof typeof IN_A_TERMINAL)[]).map((name) => (
                <Button key={name} variant="ghost" disabled={!start} onClick={() => void copy(name).catch(failed)} hint={{ hint: 'Copies one line for a terminal', explain: `Copies one line. Paste it in a terminal, then ask ${name} for something here.` }}>
                    {copied === name ? 'Copied, paste it in a terminal' : `Add to ${name}`}
                </Button>
            ))}
        </div>
    );
}
