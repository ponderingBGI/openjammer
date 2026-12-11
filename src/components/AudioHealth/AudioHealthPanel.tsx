/**
 * AudioHealthPanel (§4) — a one-screen "is my sound OK?" readout.
 *
 * Surfaces what the engine says of its sound (`audio`, `plugins`, `notes`,
 * through `core/coreHealth.ts`): the card, its latency, the input, the
 * plugins and the notes. Each row is a calm green / amber / red status so a performer can see
 * at a glance what's wrong — and fix it in one tap (Open Settings, or hand it to
 * the AI). Toggled with Ctrl/Cmd+Shift+H or the "Audio health" palette command.
 *
 * The overlay
 * chrome (portal, scrim, Escape, focus-trap, click-outside) is the oj-ui Modal;
 * the header, status pills, and actions are oj-ui primitives.
 */

import { useEffect, useMemo, useState } from 'react';
import { Modal, PanelHeader, Button, Callout, Hint, List, ListRow, StatusPill } from '@openjammer/oj-ui';
import type { StatusPillStatus } from '@openjammer/oj-ui';
import { gatherDiagnostics } from '../../utils/diagnostics';
import './AudioHealthPanel.css';
import { useBindingSet, useModalKeymap } from '../../keymap/useKeymap';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreFacts } from '../../core/useCoreFacts';
import { coreHealthView, type CoreFacts } from '../../core/coreHealth';

type Status = StatusPillStatus;

/** One readout row: the thing, and its exact value in mono inside a pill tinted by how healthy it is. */
function Row({ label, value, status, hint }: { label: string; value: string; status: Status; hint?: string }) {
    return (
        <Hint hint={hint}>
            <ListRow
                className="ah-row"
                actions={
                    <StatusPill status={status} className="ah-value">
                        {value}
                    </StatusPill>
                }
            >
                <span className="ah-label">{label}</span>
            </ListRow>
        </Hint>
    );
}

/** Before the engine answered: the view says it is asking. */
const EMPTY_FACTS: CoreFacts = { status: 'connecting', audio: null, audioKnown: false, input: null, plugins: null, pluginLatency: 0, notes: null, kinds: null };

const ASK_AI_SEED =
    'Check my audio health in OpenJammer: call get_diagnostics and get_logs, tell me ' +
    'in a sentence what (if anything) is wrong, and fix what you safely can — reversibly.';

export function AudioHealthPanel() {
    const [open, setOpen] = useState(false);
    const modalEntries = useMemo(() => [{
        actionId: 'panel.audioHealth', run: () => { setOpen(false); return true; },
    }], []);
    useModalKeymap('audio-health', open, modalEntries);
    useBindingSet(useMemo(() => ({
        id: 'audio-health-toggle',
        scope: 'global' as const,
        entries: [{ actionId: 'panel.audioHealth', run: () => { setOpen((value) => !value); return true; } }],
    }), []));

    // The readout is what the engine says (`audio`, `plugins`, `notes`), read while the panel is open.
    const facts = useCoreFacts(open);

    // Global toggle (Ctrl/Cmd+Shift+H) + the palette-command bridge. Escape-to-
    // close is now owned by the Modal's focus-trapped handler.
    useEffect(() => {
        const onCmd = () => setOpen((v) => !v);
        window.addEventListener('openjammer:toggle-audio-health', onCmd);
        return () => {
            window.removeEventListener('openjammer:toggle-audio-health', onCmd);
        };
    }, []);

    const close = () => setOpen(false);

    const env = gatherDiagnostics();

    const askAi = () => {
        setOpen(false);
        window.dispatchEvent(new CustomEvent('openjammer:ask-ai', { detail: { prompt: ASK_AI_SEED } }));
    };
    const openSettings = () => {
        setOpen(false);
        window.dispatchEvent(new CustomEvent('openjammer:toggle-settings'));
    };

    // One honest sentence before the table. It never says "all good" while the
    // engine is stopped, and it never hides a bad latency behind a green tick.
    const view = coreHealthView(facts ?? EMPTY_FACTS, `${env.version} (${env.channel})`);
    const verdict = view.verdict;

    return (
        <Modal open={open} onClose={close} ariaLabel="Audio health" size="md">
            <PanelHeader title="Audio health" onClose={close} />

            {/* The one-sentence verdict first — the rows below are the evidence. */}
            <div className="ah-verdict">
                <Callout variant={verdict.variant} title={verdict.title}>
                    <span className="sr-only">{verdict.subtitle} </span>
                    {verdict.detail}
                </Callout>
            </div>

            <List aria-label="Audio diagnostics" className="ah-rows">
                {view.rows.map((row) => <Row key={row.label} {...row} />)}
            </List>

            <footer className="ah-footer">
                <Button variant="secondary" className="ah-footer__btn" onClick={openSettings}>
                    Open Settings
                </Button>
                {/* The agent runs in the desktop app and edits the patch: a page authors no nodes. */}
                {!inWebCore() && <Button variant="primary" className="ah-footer__btn" onClick={askAi}>
                    Ask AI to fix
                </Button>}
            </footer>
        </Modal>
    );
}
