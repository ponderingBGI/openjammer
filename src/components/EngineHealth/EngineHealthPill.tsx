/**
 * EngineHealthPill — the ONE calm, ambient engine-health indicator.
 *
 * Lives in the existing app chrome (the topbar status cluster), NOT a second
 * dashboard. It subscribes to the {@link useEngineHealthStore} tri-state and
 * renders its label inside an oj-ui {@link StatusPill}: the words say the
 * state, the tint says how to read it. There is no dot and no glyph — a
 * coloured point says nothing a performer can read from the stage.
 *
 * It is deliberately QUIET:
 *   • IDLE renders the muted `idle` pill, never an alarm colour — "nothing has
 *     happened yet" must read as calm, not as a fault (cold-start cry-wolf trap).
 *   • There is no pulse / glow (No-Surprise Rule), and `prefers-reduced-motion`
 *     is honoured for the tiny hover/press feedback.
 *   • The presentation comes from the single pure {@link presentHealth} mapping,
 *     so the pill, its tooltip, and the toast policy can never tell three stories.
 *
 * Clicking (or Enter/Space) opens the existing Audio-health readout — the pill
 * is the at-a-glance signal; the panel is the detail-on-demand. The whole
 * control is keyboard-reachable and, via that same panel, Ctrl+K-reachable.
 *
 * The tooltip carries the HONEST latency tier (never dressed up as sub-5 ms).
 */

import { useEngineHealthStore, presentHealth, latencyTierLabel } from '../../store/engineHealthStore';
import { StatusPill, Hint } from '@openjammer/oj-ui';
import { isTauri } from '../../audio/executor';
import { useAudioStore } from '../../store/audioStore';
import './EngineHealthPill.css';

export function EngineHealthPill() {
    const health = useEngineHealthStore((s) => s.health);
    const reason = useEngineHealthStore((s) => s.reason);

    // The MEASURED round trip, so this sentence and the latency chip 8px to its
    // right can never give a novice two different answers (HA-06).
    const roundTrip = useAudioStore((s) => s.audioMetrics.estimatedRoundTrip);

    const present = presentHealth(health, reason);
    const tier = latencyTierLabel(isTauri(), roundTrip);
    const tooltip = `${present.label}. ${present.blurb} Latency: ${tier}.`;

    const openDetail = () => {
        window.dispatchEvent(new CustomEvent('openjammer:toggle-audio-health'));
    };

    return (
        <Hint hint={tooltip}><button
            type="button"
            className="engine-health"
            onClick={openDetail}
            aria-label={tooltip}
            data-health={health}
        >
            <StatusPill status={present.status}>{present.label}</StatusPill>
        </button></Hint>
    );
}
