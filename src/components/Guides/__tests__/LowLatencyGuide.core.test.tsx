/**
 * The low-latency guide on the core: three live checks answered by the
 * engine (`devices`, `audio`), each a row with a tinted pill, and one link to
 * the docs. No AudioContext of the page is made, and nothing beeps.
 */

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LowLatencyGuide } from '../LowLatencyGuide/LowLatencyGuide';
import { lowLatencyDocsUrl } from '../LowLatencyGuide/docsLink';
import { useLowLatencyGuide } from '../../../store/guideStore';
import { CORE_AUDIO, connectAsPage, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { getHintState, resetHints } from '@openjammer/oj-ui';
import { readFileSync } from 'node:fs';
import { HINTS } from '../../../hints';

beforeEach(() => _resetCoreModeForTests(true));
afterEach(() => {
    const guide = renderHook(() => useLowLatencyGuide()).result.current;
    act(() => guide.close());
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** The row of a check: its pill's words and tint. */
function row(label: string): { text: string; status: string } {
    const item = screen.getByText(label).closest('li')!;
    const pill = item.querySelector('.oj-status-pill, [class*="status-pill"]') as HTMLElement;
    return { text: pill.textContent ?? '', status: pill.className };
}

const openGuide = () => {
    render(<LowLatencyGuide />);
    const guide = renderHook(() => useLowLatencyGuide()).result.current;
    act(() => guide.open());
};

function usbEngine(audio = CORE_AUDIO) {
    const engine = diagnosticEngine();
    const base = engine.reply!;
    engine.reply = (line) => {
        if (line === 'devices') return ['output "Scarlett 2i2 USB" default=no current=yes channels=2 rate=48000 rates=48000'];
        if (line === 'audio') return [`audio ${audio}`];
        return base(line);
    };
    return engine;
}

describe('the low-latency guide on the core', () => {
    it('shows three live checks from the engine, each a tinted pill, and makes no AudioContext', async () => {
        const made = vi.fn();
        vi.stubGlobal('AudioContext', made);
        const session = await connectAsPage(usbEngine());
        openGuide();
        await waitFor(() => expect(row('Latency').text).not.toBe('Checking…'));
        expect(row('Interface')).toMatchObject({ text: 'Scarlett 2i2 USB' });
        expect(row('Interface').status).toMatch(/ok/);
        expect(row('Sound').text).toBe('Plays');
        expect(row('Sound').status).toMatch(/ok/);
        // 10 ms out and no input open: 10 ms in total, amber (10–20 ms).
        expect(row('Latency').text).toMatch(/^10(\.0)? ms$/);
        expect(row('Latency').status).toMatch(/warn/);
        expect(made).not.toHaveBeenCalled();
        expect(document.querySelector('[title]')).toBeNull();
        session.close();
    });

    it('marks a latency too long to play against red', async () => {
        const session = await connectAsPage(usbEngine(CORE_AUDIO.replace('latency_ms=10.0', 'latency_ms=40.0')));
        openGuide();
        await waitFor(() => expect(row('Latency').text).toMatch(/^40(\.0)? ms$/));
        expect(row('Latency').status).toMatch(/bad/);
        session.close();
    });

    it('says when no interface is found and the engine plays on no card', async () => {
        const engine = diagnosticEngine();
        const base = engine.reply!;
        engine.reply = (line) => {
            if (line === 'devices') return ['output "null" default=yes current=yes channels=2 rate=48000 rates=48000'];
            if (line === 'audio') return ['audio off'];
            return base(line);
        };
        const session = await connectAsPage(engine);
        openGuide();
        await waitFor(() => expect(row('Sound').text).not.toBe('Checking…'));
        expect(row('Interface')).toMatchObject({ text: 'None found' });
        expect(row('Interface').status).toMatch(/warn/);
        expect(row('Sound').text).toBe('No output');
        expect(row('Sound').status).toMatch(/bad/);
        session.close();
    });

    it('shows a card given no sound yet as neither playing nor failing', async () => {
        const held = await connectAsPage(usbEngine(CORE_AUDIO.replace('muted=no', 'muted=yes')));
        openGuide();
        await waitFor(() => expect(row('Sound').text).toBe('Held silent'));
        expect(row('Sound').status).toMatch(/idle/);
        held.close();
        cleanup();
        const unplayed = await connectAsPage(usbEngine(CORE_AUDIO.replace('played=96000', 'played=0')));
        openGuide();
        await waitFor(() => expect(row('Sound').text).toBe('Not played yet'));
        expect(row('Sound').status).toMatch(/idle/);
        unplayed.close();
    });

    it('lets a long device name shrink to fit, its full name in the pill’s hint', async () => {
        const session = await connectAsPage(usbEngine());
        openGuide();
        await waitFor(() => expect(row('Interface').text).toBe('Scarlett 2i2 USB'));
        const pill = screen.getByText('Interface').closest('li')!.querySelector('[data-status]') as HTMLElement;
        fireEvent.pointerEnter(pill, { pointerType: 'mouse' });
        expect(getHintState().target?.hint).toBe('Scarlett 2i2 USB');
        // A screen reader reads the pill's whole text already: the hint is not said twice.
        expect(pill.getAttribute('aria-describedby')).toBeNull();
        fireEvent.pointerLeave(pill);
        resetHints();
        // The row lets the pill give way, and keeps the label whole (jsdom loads no CSS).
        const css = readFileSync('src/components/Guides/Guide.css', 'utf8');
        const pillRule = /\.llg-row > \.oj-status-pill\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
        expect(pillRule).toMatch(/min-width:\s*0/);
        expect(pillRule).toMatch(/flex-shrink:\s*1/);
        expect(/\.llg-row__label\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/flex-shrink:\s*0/);
        session.close();
    });

    it('looks again once the engine answers, when opened before it did', async () => {
        openGuide();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(row('Interface').text).not.toBe('Scarlett 2i2 USB');
        const session = await act(async () => connectAsPage(usbEngine()));
        await waitFor(() => expect(row('Interface').text).toBe('Scarlett 2i2 USB'));
        session.close();
    });

    it('checks again when asked', async () => {
        const engine = usbEngine();
        const session = await connectAsPage(engine);
        openGuide();
        await waitFor(() => expect(row('Latency').text).toMatch(/^10/));
        const base = engine.reply!;
        engine.reply = (line) => (line === 'audio' ? [`audio ${CORE_AUDIO.replace('latency_ms=10.0', 'latency_ms=5.0')}`] : base(line));
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(row('Latency').text).toMatch(/^5(\.0)? ms$/));
        expect(row('Latency').status).toMatch(/ok/);
        session.close();
    });

    it('carries no explanation in the panel: three names, three pills, two buttons', async () => {
        const session = await connectAsPage(usbEngine());
        openGuide();
        await waitFor(() => expect(row('Latency').text).not.toBe('Checking…'));
        const dialog = screen.getByRole('dialog');
        // What is shown, not the hints' words kept for screen readers.
        const shown = dialog.cloneNode(true) as HTMLElement;
        shown.querySelectorAll('[hidden], .oj-hint-desc').forEach((e) => e.remove());
        const words = (shown.textContent ?? '').trim().split(/\s+/);
        expect(words.length).toBeLessThan(20);
        expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
        expect(shown.textContent).not.toMatch(/beep|ASIO|Focusrite|buffer/i);
        expect(dialog.textContent).not.toMatch(/ASIO|Focusrite/);
        session.close();
    });

    it('says in its hints only what the checks establish', () => {
        // Interface is a guess from the device's name, not a confirmed type.
        expect(`${HINTS.llgInterface.hint} ${HINTS.llgInterface.explain}`).toMatch(/name/i);
        // Latency is an estimate, and on the desktop it includes an open input.
        expect(HINTS.llgLatency.hint).toMatch(/estimate/i);
        expect(HINTS.llgLatency.explain).toMatch(/input/i);
    });

    it('opens the docs section for this computer’s system', async () => {
        const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
        const session = await connectAsPage(usbEngine());
        openGuide();
        fireEvent.click(screen.getByRole('button', { name: 'How to lower it' }));
        await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
        expect(String(opened.mock.calls[0]![0])).toMatch(/^https:\/\/ponderingbgi\.github\.io\/openjammer\/play\/audio-and-latency\/#(on-windows|on-macos|on-linux|lower-your-latency)$/);
        expect(lowLatencyDocsUrl('windows')).toMatch(/#on-windows$/);
        expect(lowLatencyDocsUrl('mac')).toMatch(/#on-macos$/);
        expect(lowLatencyDocsUrl('linux')).toMatch(/#on-linux$/);
        expect(lowLatencyDocsUrl('unknown')).toMatch(/#lower-your-latency$/);
        session.close();
    });
});
