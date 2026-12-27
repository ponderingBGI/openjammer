import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { NodeShell } from './NodeShell';
import { NodeFold } from './NodeFold';
import { NodeRestContext, useFoldShut } from './nodeRest';
import { Knob } from '../Knob/Knob';
import { Jack } from '../PortRow/Jack';
import { PortRow } from '../PortRow/PortRow';

const nodeShellCss = readFileSync(
    'packages/oj-ui/src/components/NodeShell/NodeShell.css',
    'utf8',
);

function rule(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return nodeShellCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}

describe('NodeShell', () => {
    it('renders the title and content, and nothing else in the header', () => {
        const { container, getByText } = render(
            <NodeShell title="Looper">
                body
            </NodeShell>,
        );
        expect(getByText('Looper')).toBeTruthy();
        expect(container.querySelector('.oj-node__header')!.textContent).toBe('Looper');
        expect(container.querySelector('.oj-node__content')!.textContent).toBe('body');
    });

    it('applies selected / dragging / agent-pending state classes', () => {
        const { container } = render(
            <NodeShell title="t" selected dragging agentPending>
                x
            </NodeShell>,
        );
        const cls = container.querySelector('.oj-node')!.className;
        expect(cls).toContain('is-selected');
        expect(cls).toContain('is-dragging');
        expect(cls).toContain('is-agent-pending');
    });

    it('frames the whole card when it is chosen and reserves the focus ring for focus-visible', () => {
        const selected = rule('.oj-node.is-selected');
        const focused = rule('.oj-node:focus-visible');
        const selectedAndFocused = rule('.oj-node.is-selected:focus-visible');

        expect(selected).toContain('box-shadow: 0 0 0 var(--node-ring) var(--accent-primary)');
        expect(selected).not.toContain('var(--focus-ring)');
        expect(focused).toContain('var(--focus-ring)');
        expect(selectedAndFocused).toContain('calc(var(--node-ring) + 3px)');
    });

    it('opens the body with the port row: inputs left, outputs right', () => {
        const { container } = render(
            <NodeShell title="t" inputs={<span data-testid="in" />} outputs={<span data-testid="out" />}>
                <div data-testid="body" />
            </NodeShell>,
        );
        const content = container.querySelector('.oj-node__content')!;
        const ports = content.querySelector('.oj-node__ports')!;
        // D7: the sockets live INSIDE the body padding, as its first row.
        expect(content.firstElementChild).toBe(ports);
        expect(ports.querySelector('.oj-node__ports-in [data-testid="in"]')).toBeTruthy();
        expect(ports.querySelector('.oj-node__ports-out [data-testid="out"]')).toBeTruthy();
    });

    it('omits the port row entirely when no ports are given', () => {
        const { container } = render(<NodeShell title="t">x</NodeShell>);
        expect(container.querySelector('.oj-node__ports')).toBeNull();
    });

    it('omits the port row when the port slots are empty arrays', () => {
        const { container } = render(
            <NodeShell title="t" inputs={[]} outputs={[]}>
                x
            </NodeShell>,
        );
        expect(container.querySelector('.oj-node__ports')).toBeNull();
    });

    it('forwards headerProps to the drag handle and renders a headerAction', () => {
        const { container } = render(
            <NodeShell
                title="t"
                headerProps={{ 'aria-label': 'drag' } as React.HTMLAttributes<HTMLDivElement>}
                headerAction={<button type="button">open</button>}
            >
                x
            </NodeShell>,
        );
        const header = container.querySelector('.oj-node__header')!;
        expect(header.getAttribute('aria-label')).toBe('drag');
        expect(header.querySelector('button')!.textContent).toBe('open');
    });

    it('at rest tucks the sockets it is told to, folds what is in a NodeFold, and opens with one flag', () => {
        const card = (open: boolean) => (
            <NodeRestContext.Provider value={{ open, tucked: (port) => port === 'bend' }}>
                <NodeShell title="t" inputs={[<PortRow key="n" side="input" data-port-id="notes" label="notes" />, <PortRow key="b" side="input" data-port-id="bend" label="bend" />]}>
                    <NodeFold>more</NodeFold>
                </NodeShell>
            </NodeRestContext.Provider>
        );
        const { container, rerender } = render(card(false));
        const tucked = () => [...container.querySelectorAll('.oj-port-row.is-tucked')].map((row) => row.textContent);
        expect(container.querySelector('.oj-node')!.className).not.toContain('is-open');
        expect(tucked()).toEqual(['bend']);
        expect(container.querySelector('.oj-node__fold')!.textContent).toBe('more');
        rerender(card(true));
        // Which sockets are tucked stays; an open card draws them all the same.
        expect(container.querySelector('.oj-node')!.className).toContain('is-open');
        expect(nodeShellCss).toMatch(/\.oj-node:not\(\.is-open[^{]*\{[^]*\.oj-port-row\.is-tucked/);
    });

    it('knows what folds away in it from that itself, and forgets it when the last of it goes', () => {
        const shell = (folds: number) => <NodeShell title="t">{Array.from({ length: folds }, (_, i) => <NodeFold key={i}>x</NodeFold>)}</NodeShell>;
        const { container, rerender } = render(shell(2));
        const content = container.querySelector('.oj-node__content')!;
        expect(content.getAttribute('data-folds')).toBe('2');
        rerender(shell(1));
        expect(content.getAttribute('data-folds')).toBe('1');
        rerender(shell(0));
        expect(content.hasAttribute('data-folds')).toBe(false);
    });

    it('has a dial\'s socket wait on a resting card unless a cable of its own goes there', () => {
        const { container } = render(
            <NodeRestContext.Provider value={{ open: false, tucked: (port) => port !== 'cutoff', goesIn: (port) => (port === 'bend' ? 'notes' : undefined) }}>
                <NodeShell title="t">
                    <Knob label="Cutoff" value={0} min={0} max={1} onChange={() => {}} socket={<Jack kind="control" data-port-id="cutoff" />} />
                    <Knob label="Bend" value={0} min={0} max={1} onChange={() => {}} socket={<Jack kind="control" data-port-id="bend" />} />
                </NodeShell>
            </NodeRestContext.Provider>,
        );
        const jack = (port: string) => container.querySelector(`.oj-knob-wrap [data-port-id="${port}"]`)!;
        expect(jack('cutoff').parentElement!.className).toBe('oj-jack');
        expect(jack('bend').parentElement!.className).toContain('is-tucked');
        // The rope it is part of goes into the card at the notes.
        expect(jack('bend').getAttribute('data-goes-in')).toBe('notes');
        expect(nodeShellCss).toMatch(/\.oj-node:not\(\.is-open[^{]*\{[^]*\.oj-jack\.is-tucked/);
    });

    it('reports folded controls as shut until the card opens or shown is set', () => {
        const Probe = () => <span data-testid="shut">{String(useFoldShut())}</span>;
        const view = (open: boolean, shown = false) => (
            <NodeRestContext.Provider value={{ open }}>
                <NodeShell title="t">
                    <NodeFold shown={shown}><Probe /></NodeFold>
                </NodeShell>
            </NodeRestContext.Provider>
        );
        const { getByTestId, rerender } = render(view(false));
        expect(getByTestId('shut').textContent).toBe('true');
        rerender(view(false, true));
        expect(getByTestId('shut').textContent).toBe('false');
        rerender(view(true, false));
        expect(getByTestId('shut').textContent).toBe('false');
    });
});
