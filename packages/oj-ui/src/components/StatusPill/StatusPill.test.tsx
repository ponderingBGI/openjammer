import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { StatusPill } from './StatusPill';

const statusPillCss = readFileSync('packages/oj-ui/src/components/StatusPill/StatusPill.css', 'utf8');

describe('StatusPill', () => {
    it('writes ok and warn labels in the contrast-safe ink tokens', () => {
        expect(statusPillCss).toMatch(/--ok\s*\{[\s\S]*?color:\s*var\(--success-ink\)/);
        expect(statusPillCss).toMatch(/--warn\s*\{[\s\S]*?color:\s*var\(--warning-ink\)/);
        expect(statusPillCss).toMatch(/--bad\s*\{[\s\S]*?color:\s*var\(--danger-ink\)/);
    });

    it('tints the ground with the state colour and never paints a dot', () => {
        expect(statusPillCss).toMatch(/--ok\s*\{[\s\S]*?background:\s*color-mix\([^)]*var\(--accent-success\)/);
        expect(statusPillCss).toMatch(/border-radius:\s*var\(--radius-pill\)/);
        expect(statusPillCss).not.toMatch(/::before|::after/);
    });

    it('renders its label inside the pill with the base class and the status modifier', () => {
        const { container } = render(<StatusPill status="ok">Connected</StatusPill>);
        const pill = container.querySelector('span')!;
        expect(pill.className).toContain('oj-status-pill');
        expect(pill.className).toContain('oj-status-pill--ok');
        expect(pill.textContent).toBe('Connected');
        expect(pill.children.length).toBe(0);
    });

    it('mirrors the status onto the data-status attribute', () => {
        const { container } = render(<StatusPill status="bad">Stopped</StatusPill>);
        expect(container.querySelector('span')!.getAttribute('data-status')).toBe('bad');
    });

    it('applies the right modifier for each status', () => {
        const statuses = ['ok', 'warn', 'bad', 'idle', 'info'] as const;
        for (const status of statuses) {
            const { container } = render(<StatusPill status={status}>{status}</StatusPill>);
            const cls = container.querySelector('span')!.className;
            expect(cls).toContain(`oj-status-pill--${status}`);
        }
    });

    it('merges a caller className after the base classes', () => {
        const { container } = render(
            <StatusPill status="warn" className="extra">
                Unsaved
            </StatusPill>,
        );
        expect(container.querySelector('span')!.className).toBe('oj-status-pill oj-status-pill--warn extra');
    });

    it('forwards native props (aria-label, data-*), and takes title as its hint', () => {
        const { container } = render(
            <StatusPill status="info" title="state" aria-label="connected" data-testid="d">
                Live
            </StatusPill>,
        );
        const pill = container.querySelector('span')!;
        expect(pill.hasAttribute('title')).toBe(false);
        expect(pill).toHaveAccessibleDescription('state');
        expect(pill.getAttribute('aria-label')).toBe('connected');
        expect(pill.getAttribute('data-testid')).toBe('d');
    });
});
