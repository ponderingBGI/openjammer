/**
 * The low-latency guide: three live checks and one link.
 *
 * Interface, Sound and Latency, each a row whose state is a tinted pill and
 * whose meaning is its hint (`src/hints.ts`). How to lower the latency, per
 * operating system, lives in the docs ("Audio setup & latency"); the link
 * opens the section for this computer's system.
 *
 * The engine answers the checks (`devices`, `audio`), not an AudioContext
 * of this page.
 */

import { useEffect, useRef, useState } from 'react';
import { Button, Hint, StatusPill, type HintEntry, type StatusPillStatus } from '@openjammer/oj-ui';
import { GuideContainer } from '../GuideContainer';
import { useLowLatencyGuide } from '../../../store/guideStore';
import {
  detectPlatform,
  type AudioDeviceInfo,
  type LatencyInfo,
  formatLatency,
  getLatencyRating,
  type Platform,
} from '../../../utils/audioLatencyTests';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { coreAudioCheck, coreExternalDevices, coreLatencyInfo, type CoreAudioCheck } from '../../../core/coreGuideChecks';
import { openExternal } from '../../../ai/tauri';
import { HINTS } from '../../../hints';
import { lowLatencyDocsUrl } from './docsLink';
import '../Guide.css';

/** One check's state: its pill's words and tint. `named`: the words are a device's name, which may be cut short. */
interface Shown {
  status: StatusPillStatus;
  text: string;
  named?: true;
}

const CHECKING: Shown = { status: 'idle', text: 'Checking…' };

function latencyShown(latency: LatencyInfo): Shown {
  const rating = getLatencyRating(latency.totalLatency);
  return { status: rating === 'good' ? 'ok' : rating === 'okay' ? 'warn' : 'bad', text: formatLatency(latency.totalLatency) };
}

/** The sound check's pill. A card given no sound yet is neither green nor red. */
function soundShown(result: CoreAudioCheck): Shown {
  if (result.offline) return { status: 'bad', text: 'No engine' };
  if (result.held === 'silent') return { status: 'idle', text: 'Held silent' };
  if (result.held === 'unplayed') return { status: 'idle', text: 'Not played yet' };
  return result.success ? { status: 'ok', text: 'Plays' } : { status: 'bad', text: 'No output' };
}

function interfaceShown(devices: AudioDeviceInfo[]): Shown {
  return devices.length ? { status: 'ok', text: devices[0]!.label, named: true } : { status: 'warn', text: 'None found' };
}

export function LowLatencyGuide() {
  const guide = useLowLatencyGuide();
  const session = useCoreRuntime((s) => s.binding?.session ?? null);
  // Opened before the engine answers, the guide looks again once it does.
  const coreLive = useCoreRuntime((s) => s.status === 'live');
  const engineKey = coreLive ? session : null;

  const [platform] = useState<Platform>(() => detectPlatform());
  const [device, setDevice] = useState<Shown>(CHECKING);
  const [sound, setSound] = useState<Shown>(CHECKING);
  const [latency, setLatency] = useState<Shown>(CHECKING);
  const [running, setRunning] = useState(false);

  // Each run's number: a run that a newer one (or a close) replaced writes nothing.
  const lastRun = useRef(0);

  /** Run the checks: the engine names the devices, measures the latency and says whether its card plays. */
  const run = async (alive: () => boolean = () => true) => {
    const id = ++lastRun.current;
    const current = () => alive() && lastRun.current === id;
    setRunning(true);
    setDevice(CHECKING);
    setLatency(CHECKING);
    setSound(CHECKING);
    void coreExternalDevices(session)
      .then(interfaceShown, (): Shown => ({ status: 'bad', text: 'Could not look' }))
      .then((shown) => {
        if (current()) setDevice(shown);
      });
    const [measured, played] = await Promise.all([
      coreLatencyInfo(session).then(latencyShown, (error: unknown): Shown => (error instanceof Error && /no sound card/i.test(error.message) ? { status: 'idle', text: 'Not measured' } : { status: 'bad', text: 'Not measured' })),
      coreAudioCheck(session).then(soundShown, (): Shown => ({ status: 'bad', text: 'Does not play' })),
    ]);
    if (!current()) return;
    setLatency(measured);
    setSound(played);
    setRunning(false);
  };

  useEffect(() => {
    if (!guide.isOpen) return undefined;
    let alive = true;
    void run(() => alive);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the guide opens and when the engine answers; `run` is a fresh closure each render, and depending on it would re-run the checks on every render
  }, [guide.isOpen, engineKey]);

  return (
    <GuideContainer
      isOpen={guide.isOpen}
      onClose={guide.close}
      title="Low latency"
      compact
      footer={
        <div className="guide-footer-actions llg-footer">
          <Button variant="link" hint={HINTS.llgDocs} onClick={() => void openExternal(lowLatencyDocsUrl(platform))}>
            How to lower it
          </Button>
          <span className="llg-spacer" />
          <Button variant="secondary" onClick={() => void run()} loading={running} hint={HINTS.llgCheck}>
            Check again
          </Button>
        </div>
      }
    >
      <ul className="llg-rows" aria-label="Checks">
        <Row label="Interface" hint={HINTS.llgInterface} shown={device} />
        <Row label="Sound" hint={HINTS.llgSound} shown={sound} />
        <Row label="Latency" hint={HINTS.llgLatency} shown={latency} />
      </ul>
    </GuideContainer>
  );
}

/** One check: its name (its hint on hover and keyboard focus) and its state as a tinted pill, which a long device name cannot push out of the row. */
function Row({ label, hint, shown }: { label: string; hint: HintEntry; shown: Shown }) {
  return (
    <li className="llg-row">
      <Hint {...hint}>
        <span className="llg-row__label" tabIndex={0}>
          {label}
        </span>
      </Hint>
      {shown.named ? (
        // The full name on hover; a screen reader already reads it whole.
        <Hint hint={shown.text} describe={false}>
          <StatusPill status={shown.status}>{shown.text}</StatusPill>
        </Hint>
      ) : (
        <StatusPill status={shown.status}>{shown.text}</StatusPill>
      )}
    </li>
  );
}
