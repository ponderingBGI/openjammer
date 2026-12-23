/** Who does the asking: an account of the person's, or the agent they use already. */

import { Button, dismissHint, Hint } from '@openjammer/oj-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { accountFrom, SERVICE_NAMES, signIn, signInAtOpenRouter, signOut, useAccount } from '../../ai/ask/account';
import { lookForAgents, stop, useDoor } from '../../ai/door';
import { getInvoke, isTauri, openExternal } from '../../ai/tauri';
import { useAskStore } from '../../store/askStore';
import { Strand } from './Strand';

export function Who({ onDone }: { onDone: () => void }) {
    const account = useAccount((state) => state.account);
    const held = useAskStore((state) => state.held);
    const [away, setAway] = useState<AbortController | null>(null);
    const [pasted, setPasted] = useState('');
    const [wrong, setWrong] = useState('');
    // In the desktop app the code OpenRouter shows is pasted here: a browser cannot come back to the app.
    const [typed, setTyped] = useState<{ code: (code: string) => void } | null>(null);
    useEffect(() => () => away?.abort(), [away]);
    const agents = useDoor((state) => state.agents);
    const [own, setOwn] = useState(false);
    const first = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        first.current?.focus({ preventScroll: true });
        // Nobody asked what the button is: it was reached by itself.
        dismissHint();
    }, []);

    const go = () => {
        const away = new AbortController();
        setAway(away);
        setWrong('');
        const code = isTauri() ? new Promise<string>((resolve) => setTyped({ code: resolve })) : undefined;
        signInAtOpenRouter(away.signal, code).then(
            (found) => {
                signIn(found);
                onDone();
            },
            (error: unknown) => {
                if (away.signal.aborted) return;
                setAway(null);
                setTyped(null);
                setWrong(error instanceof Error ? error.message : 'That did not work.');
            },
        );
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

    if (own) return <OwnAgent onDone={onDone} />;
    const waiting = away !== null && !typed;
    let body: ReactNode;
    if (account) {
        body = (
            <div className="ask-who__account">
                <span>{SERVICE_NAMES[account.service]}</span>
                <small>{account.model}</small>
                <Button variant="ghost" onClick={signOut}>
                    Sign out
                </Button>
            </div>
        );
    } else {
        body = (
            <>
                <Button variant="primary" onClick={go} disabled={waiting} hint={{ hint: 'Claude, GPT, Gemini and more', explain: 'Opens OpenRouter, where one account pays for Claude, GPT, Gemini and many others. You say yes there and come back.' }}
                    ref={first}
                >
                    {waiting ? 'Say yes in the other window' : 'Sign in with OpenRouter'}
                </Button>
                <form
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
                </form>
            </>
        );
    }
    return (
        <div className="ask-who">
            <div className="ask-who__held">
                <Strand mood={waiting ? 'working' : 'still'} />
                <span>{held?.words ?? 'Who does the asking'}</span>
            </div>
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
            {!agents.length && (
                <Button variant="ghost" onClick={() => setOwn(true)} hint={{ hint: 'Claude Desktop, Claude Code, Codex', explain: 'An agent you use already works in this patch, on the subscription you have with it. You talk to it there, and see it work here.' }}>
                    Use my own agent
                </Button>
            )}
        </div>
    );
}

/** What a terminal starts: the desktop app hands over the program it carries, and a page serves it. */
async function program(): Promise<string> {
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
    useEffect(() => void program().then(setStart, failed), []);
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
