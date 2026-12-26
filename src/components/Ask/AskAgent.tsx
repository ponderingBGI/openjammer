/**
 * The person's own agent, at the pebble: whether it may come in, what it asks
 * before it does it on the computer, and that it
 * works here while it does. Nothing waits for an answer; the canvas is theirs.
 */

import { Button, IconButton, IconClose } from '@openjammer/oj-ui';
import { useCallback, useState, type ReactNode } from 'react';
import { useQuestions } from '../../ai/assistant/allow';
import { stopJob, useJob } from '../../ai/assistant/job';
import { letIn, stop, turnAway, useDoor } from '../../ai/door';
import { Strand } from './Strand';
import type { AgentWork } from './useAgentWork';
import { useMorph, type Box } from './useMorph';

const ABOVE = 10;

interface AskAgentProps {
    /** The pebble it grows out of. */
    pebble: Box;
    work: AgentWork | null;
    /** Where its string is, for the light to start from. */
    strand: (element: HTMLElement | null) => void;
}

export function AskAgent(props: AskAgentProps) {
    const { asking, elsewhere, agents } = useDoor();
    const atJob = useJob(({ at }) => at?.apart === true);
    const question = useQuestions(({ questions }) => questions[0]);
    if (question) {
        return (
            <Slip {...props} key={question.what} name={`${question.name} asks: ${question.what}`} working={false}>
                <Button variant="primary" onClick={() => question.answer(true)}>
                    Let it
                </Button>
                <IconButton label="No" onClick={() => question.answer(false)}>
                    <IconClose />
                </IconButton>
            </Slip>
        );
    }
    if (asking) {
        return (
            <Slip {...props} key={asking.port} name={`Let ${asking.name} in?`} working={false}>
                <Button variant="primary" onClick={() => letIn(false)}>
                    Yes
                </Button>
                <Button variant="ghost" onClick={() => letIn(true)} hint={{ hint: 'Never ask about this one again', explain: 'It comes in by itself from now on, until you stop it.' }}>
                    Always
                </Button>
                <IconButton label="No" onClick={turnAway}>
                    <IconClose />
                </IconButton>
            </Slip>
        );
    }
    if (elsewhere) return <Slip {...props} name="Openjammer is open in your other tab." working={false} />;
    if (!props.work) return null;
    const { agent } = props.work;
    const port = agents.find(({ name }) => name === agent)?.port;
    return (
        <Slip {...props} key={agent} name={agent} working>
            {(atJob || port !== undefined) && (
                <IconButton label="Stop" onClick={() => (atJob ? stopJob() : stop(port))}>
                    <IconClose />
                </IconButton>
            )}
        </Slip>
    );
}

function Slip({ pebble, strand, name, working, children }: AskAgentProps & { name: string; working: boolean; children?: ReactNode }) {
    const place = useCallback(({ height }: { height: number }) => ({ x: pebble.x, y: pebble.y - height - ABOVE }), [pebble.x, pebble.y]);
    const [from] = useState(pebble);
    const { box, inside } = useMorph(place, from);
    return (
        <div ref={box} className="ask-box ask-slip">
            <div ref={inside} className="ask-slip__inside ask-agent">
                <span ref={strand} className="ask-slip__strand">
                    <Strand mood={working ? 'working' : 'still'} pluck={working ? 0 : 1} />
                </span>
                <span className="ask-slip__text" role="status">
                    {name}
                </span>
                {children}
            </div>
        </div>
    );
}
