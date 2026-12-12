/** The text-only face of a brief brought in by a parent. Edits stay on the canvas until returned. */
import { useState } from 'react';
import { Button } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { quoteText } from '../../core/protocol';
import { PROMPT_LIMIT, PROVIDERS, returnBrief, SHAPES } from '../../core/web/pictureEmbed';

export function PictureBrief({ node, binding }: { node: GraphNode; binding: CoreGraphBinding }) {
    const data = node.data as Record<string, string>;
    const [prompt, edit] = useState(data.prompt);
    const [held, setHeld] = useState(data.prompt);
    const [error, setError] = useState(false);
    if (held !== data.prompt) {
        setHeld(data.prompt);
        edit(data.prompt);
    }
    const set = (port: string, text: string) => void binding.setInput(node.id, port, quoteText(text));
    return <div className="core-face picture-brief" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <label>Scene description
            <textarea rows={7} value={prompt} placeholder="Describe the subject, setting and light" maxLength={PROMPT_LIMIT}
                onChange={(event) => edit(event.target.value)}
                onBlur={() => { if (prompt !== data.prompt) set('prompt', prompt); }} />
        </label>
        <div className="picture-brief__fields">
            <label>Generator
                <select value={data.provider} onChange={(event) => set('provider', event.target.value)}>
                    <option value={PROVIDERS[0]}>ChatGPT</option>
                    <option value={PROVIDERS[1]}>Gemini</option>
                </select>
            </label>
            <label>Shape
                <select value={data.shape} onChange={(event) => set('shape', event.target.value)}>
                    {SHAPES.map((shape) => <option key={shape}>{shape}</option>)}
                </select>
            </label>
        </div>
        <Button variant="primary" onClick={async () => setError(!await returnBrief(binding, node.id))}>Use in Lycatra</Button>
        {error && <span role="alert">Return a single brief with no wires.</span>}
    </div>;
}
