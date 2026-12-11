/**
 * M0 — capability seam gate.
 *
 * Pins the ONE platform-capability descriptor every agent / code-node / auth /
 * learning consumer reads: inside the desktop app the full desktop row, in a
 * page the honest degraded subset. If
 * either drifts, a platform silently gains/loses a feature — exactly what this
 * seam exists to prevent.
 */

import { describe, it, expect } from 'vitest';
import {
    BROWSER_CAPABILITIES,
    DESKTOP_CAPABILITIES,
    agentTransportLabel,
    canHostJail,
    platformCapabilities,
} from '../capabilities';

describe('EngineCapabilities (M0 spine seam)', () => {
    it('desktop row is the full flagship set', () => {
        expect(DESKTOP_CAPABILITIES).toEqual({
            agent: 'pi-subprocess',
            codeNodes: 'author-and-run',
            auth: 'keychain-loopback',
            learning: 'pi-memory',
            sandbox: 'host-jailed',
        });
    });

    it('browser row is the honest degraded subset', () => {
        expect(BROWSER_CAPABILITIES).toEqual({
            agent: 'none',
            codeNodes: 'run-only',
            auth: 'none',
            learning: 'local-only',
            sandbox: 'none',
        });
    });

    it('inside the desktop app the platform is the full desktop row', () => {
        (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {};
        try {
            expect(platformCapabilities()).toEqual(DESKTOP_CAPABILITIES);
        } finally {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
        }
    });

    it('in a page the platform is the degraded browser row', () => {
        expect(platformCapabilities()).toEqual(BROWSER_CAPABILITIES);
    });

    it('agent gating: desktop offers the agent, browser does not', () => {
        expect(DESKTOP_CAPABILITIES.agent !== 'none').toBe(true);
        expect(BROWSER_CAPABILITIES.agent !== 'none').toBe(false);
    });

    it('agentTransportLabel covers every agent variant', () => {
        expect(agentTransportLabel('pi-subprocess')).toMatch(/local/i);
        expect(agentTransportLabel('remote-proxy')).toMatch(/remote/i);
        expect(agentTransportLabel('none')).toMatch(/unavailable/i);
    });

    it('sandbox gating: only a host-jailed platform can offer YOLO', () => {
        // The YOLO toggle precondition: a platform that cannot OS-confine the
        // agent in the first place has no guards to drop.
        expect(canHostJail(DESKTOP_CAPABILITIES.sandbox)).toBe(true);
        expect(canHostJail(BROWSER_CAPABILITIES.sandbox)).toBe(false);
    });
});
