/**
 * EngineHealthPill — the calm tri-state mapping + the ambient render.
 *
 * Two layers:
 *   • The PURE {@link presentHealth} mapping — the single source of truth the
 *     pill AND the toast policy read. IDLE must NEVER be an alarm; DEGRADED →
 *     ochre/warn; DEAD → clay/bad and the only alarm.
 *   • The component wiring — the state is a label inside a tinted status pill
 *     (never a naked colour, never a dot), carries the honest latency tier in its tooltip, and opens
 *     the existing Audio-health readout on click (no second dashboard).
 */

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { EngineHealthPill } from '../EngineHealthPill';
import {
    presentHealth,
    latencyTierLabel,
    useEngineHealthStore,
} from '../../../store/engineHealthStore';

afterEach(() => {
    cleanup();
    useEngineHealthStore.setState({ health: 'IDLE', reason: '' });
});

describe('presentHealth (pure mapping)', () => {
    it('IDLE is the muted, non-alarm state', () => {
        const p = presentHealth('IDLE');
        expect(p.status).toBe('idle');
        expect(p.isAlarm).toBe(false);
    });

    it('DEGRADED maps to the ochre warn token and stays non-alarm', () => {
        const p = presentHealth('DEGRADED');
        expect(p.status).toBe('warn');
        expect(p.isAlarm).toBe(false);
        expect(p.label).toMatch(/degrad/i);
    });

    it('DEAD maps to the clay bad token and is the only alarm', () => {
        const p = presentHealth('DEAD');
        expect(p.status).toBe('bad');
        expect(p.isAlarm).toBe(true);
        expect(p.label).toMatch(/stopp/i);
    });

    it('folds the reason into the blurb when present', () => {
        const p = presentHealth('DEAD', 'IPC bridge absent');
        expect(p.blurb).toContain('IPC bridge absent');
    });

    it('is honest about latency tiers (device-dependent native, never sub-5 ms browser)', () => {
        // Native is device-dependent: it CAN be sub-5 ms when the device grants a
        // small buffer (measured ~1.3 ms, Fixed(64) @ 48 kHz on a Windows test
        // machine) and ~10 ms+ when it forces a larger period — so the honest
        // label names BOTH ends of the range, not a single fixed figure.
        expect(latencyTierLabel(true)).toMatch(/sub-?5 ms/i);
        expect(latencyTierLabel(true)).toMatch(/10 ms/i);
        expect(latencyTierLabel(true)).toMatch(/device-dependent/i);
        // The browser tier is never dressed up as sub-5 ms — it is an honest tier.
        expect(latencyTierLabel(false)).not.toMatch(/sub-?5|under 5/i);
        expect(latencyTierLabel(false)).toMatch(/15.?25/);
    });
});

describe('EngineHealthPill (component)', () => {
    beforeEach(() => {
        useEngineHealthStore.setState({ health: 'IDLE', reason: '' });
    });

    it('says the state in words inside a status pill, with no dot or glyph', () => {
        const { container } = render(<EngineHealthPill />);
        const pill = screen.getByText('Sound ready');
        expect(pill.classList.contains('oj-status-pill')).toBe(true);
        expect(pill.getAttribute('data-status')).toBe('idle');
        expect(container.querySelector('.oj-status-dot')).toBeNull();
        expect(container.textContent).toBe('Sound ready');
    });

    it('reflects the live store state', () => {
        render(<EngineHealthPill />);
        act(() => {
            useEngineHealthStore.setState({ health: 'DEAD', reason: 'stream down' });
        });
        const pill = screen.getByText('Sound stopped');
        expect(pill.getAttribute('data-status')).toBe('bad');
    });

    it('carries the honest latency tier in its tooltip and never says sub-5 ms', () => {
        render(<EngineHealthPill />);
        const btn = screen.getByRole('button');
        // The hint bubble says the button's name: that name is the tooltip.
        expect(btn.hasAttribute('title')).toBe(false);
        const tip = btn.getAttribute('aria-label') ?? '';
        expect(tip).toMatch(/15.?25 ms|10 ms/);
        expect(tip).not.toMatch(/sub-?5|under 5/i);
    });

    it('opens the existing Audio-health readout on click (no second dashboard)', () => {
        render(<EngineHealthPill />);
        let opened = false;
        const onOpen = () => {
            opened = true;
        };
        window.addEventListener('openjammer:toggle-audio-health', onOpen);
        try {
            fireEvent.click(screen.getByRole('button'));
        } finally {
            window.removeEventListener('openjammer:toggle-audio-health', onOpen);
        }
        expect(opened).toBe(true);
    });
});
