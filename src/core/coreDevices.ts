/**
 * MIDI devices on the core: plug one in and it is on the canvas, playing.
 *
 * On the desktop the engine opens the inputs of the computer and says what
 * comes and goes (`midi here|opened|closed`) and what is touched (`heard`). A
 * page asks the browser for its devices and passes on what they send. Either
 * way a device reaches the patch here:
 *
 * - One the library knows arrives as it is plugged in; any other, and one that
 *   was there before the app opened, arrives at the first touch, so that opening
 *   a song changes nothing by itself. The note that brought it is played.
 *   Those there when a person allows a page its devices arrive then.
 * - Arriving is one edit (`deviceEdits.ts`), so one undo sends it away again,
 *   and it stays away until it is plugged in anew or the canvas is
 *   (`newCanvas.ts`).
 * - A control no one knows is learned as it is touched (`midi/learn.ts`).
 * - Where a hand left a knob is written into the map once it rests, so a song
 *   sounds the same when it is opened again. That is playing, not editing:
 *   it is in no undo.
 */

import { isMappedOutput, outputsOf, readMap, widened, writeMap, type Entry } from '../midi/controls';
import { boundTo, PEDAL, readDoes, writeDoes, type Does } from '../midi/does';
import { controlFor, deviceOf, DRUM_CHANNEL, hears, keptName, nameMatches, namesIn, playedPorts, readMessage, readSource, sameSource, type Control, type Heard } from '../midi/devices';
import { hearsPort, deviceKey, faceFor, followButtons, heldButton, heldDial, heldIsJoined, keepLearned, loadLibrary, tellHeard, useDevices } from '../midi/deviceStore';
import { followGamepads } from '../midi/gamepads';
import { drawnSize, touched, type Sent } from '../midi/learn';
import { openWebMidi, pluggedIn, webMidi } from '../midi/webMidi';
import { knobTurned } from '../song/turns';
import { logger } from '../utils/log';
import { stepBackForCards } from '../utils/stepBack';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import type { CoreGraphBinding } from './coreGraph';
import { scopeOf, splitStoreId } from './coreGroups';
import { midiLine } from './coreLive';
import { showPlayed } from './coreLiveStore';
import { songId } from './coreSongNotes';
import { inWebCore } from './coreSwitch';
import { arriveLines, cardOf, letGo, midiNodes, takeDials, takeKeys, takenTo, textOf } from './deviceEdits';
import { isOnOff } from './flips';
import { openInputFor } from './coreInput';
import { LOOPER_KIND } from './coreLoopers';
import { dialOf, holdOf, patchAfter } from './joins';
import { RECORDER_KIND, takesNow } from './takePress';
import { askNow } from './askNow';
import { records } from './looperTakes';
import { morphAt } from './morph';
import { doesHere, forgetPadsBefore, padsBefore } from './padsAlong';
import { emptyOverlay, type CoreModel } from './projection';
import { triesKey } from './trial';
import { press } from './presses';
import { formatNumber, quoteText, splitRef } from './protocol';
import { onceHere } from './web/soundsComing';

const log = logger('midi');

/** Ports of one device open one after another: the best of them is chosen once they all have. */
const TOGETHER_MS = 250;
/** How long a control stands still before it can be given to the next dial, while controls are learned. */
const STILL_MS = 400;
/** How long a knob rests before where it stands is written into the patch. */
const RESTS_MS = 900;
/** How long after a knob's last word what it gives is still its hand's: less than the engine leaves its dial to it (`HOLDS` in `oj-timeline`'s `host.rs`). */
const HAND_MS = 400;

/** The control at an output of `node` was turned: the song hears of it, for the dials its cables lead to. */
function tellTurned(binding: CoreGraphBinding, node: string, output: string, value: number, before: number): void {
    const { holder, local } = splitStoreId(node);
    const level = scopeOf(binding.model(), binding.session.insides, holder);
    const refs = [...level?.model.patch.wires ?? []].flatMap(([to, from]) => (from === `${local}.${output}` ? [`${level!.prefix}${dialOf(level!.model.patch, to)}`] : []));
    if (refs.length) knobTurned(`${node}.${output}`, refs, value, before);
}

/** What follows the controls a hand moves, for each patch with devices (`attachDevices`). */
const followed = new WeakMap<CoreGraphBinding, { follow: (node: string, output: string, start: number | null) => void; settle: () => void }>();

/** Where the knobs a hand moves stand is in the patch before anything else is done to it: the next edit may give them to another instrument. */
export const settleKnobs = (binding: CoreGraphBinding): void => followed.get(binding)?.settle();

/** Turn what a device's control turns, from the screen. The control takes it on from there, wherever it stands itself. */
function turnControl(binding: CoreGraphBinding, node: string, output: string, { low, high, start }: Entry, value: number): void {
    const [least, most] = low < high ? [low, high] : [high, low];
    const to = Math.min(most, Math.max(least, value));
    void binding.session.note(`note ${node} put ${output} ${formatNumber(to)}`);
    followed.get(binding)?.follow(node, output, start);
    binding.hub.turned(`${node}.${output}`, to);
}

/** Whether a message is a press: a pad hit however softly, a button or a pedal past its middle. */
const pressed = ({ what, raw }: Heard): boolean => (what === 'note' ? raw > 0 : what === 'cc' && raw >= 64);

/** Ports a device has arrived by since it was plugged in: taken back, it stays away. */
const arrived = new Set<string>();

/** The canvas begins anew: a device that is still plugged in arrives again at its next touch. */
export const welcomeDevices = (): void => arrived.clear();

/** Bring this computer's MIDI devices to a patch. Returns the function that lets them go. */
export function attachDevices(binding: CoreGraphBinding): () => void {
    const session = binding.session;
    const web = inWebCore();
    welcomeDevices();
    let alive = true;
    const offs: Array<() => void> = [];
    /** Ports on their way into the patch, with the notes held on them since. */
    const coming = new Map<string, Map<number, number[]>>();
    const sent = new Map<string, Sent>();
    const fresh = new Set<string>();
    /** Whether a person just asked for the devices there are: then unknown ones arrive too. */
    let asked = false;
    let settle: ReturnType<typeof setTimeout> | null = null;

    /** Game controllers plugged in: the page hears them, not the engine, on the desktop too. */
    const pads = new Set<string>();
    const passes = (port: string) => web || pads.has(port);
    /** The keys down on each device, with the nodes they went to. */
    const down = new Map<string, Map<number, { bytes: number[]; nodes: string[] }>>();
    /** How many notes were played since the patch opened. */
    let strikes = 0;
    /** Light a key on the card. The engine says what others play, and not what came from a page or from a device of its own. */
    const light = (id: string, bytes: number[]) => {
        const heard = readMessage(bytes);
        if (heard?.what === 'note') showPlayed(id, { what: heard.raw ? 'on' : 'off', key: heard.number });
    };
    const pass = (id: string, bytes: number[]) => {
        void session.note(midiLine(id, bytes)!);
        light(id, bytes);
    };

    const setHere = (here: readonly string[]) => useDevices.setState({ here: [...new Set(here)] });

    const arrive = async (port: string, byKey = false) => {
        if (arrived.has(port) || coming.has(port) || session.status !== 'live') return;
        if (midiNodes(session).some(({ name }) => nameMatches(name, port))) return;
        const held = new Map<number, number[]>();
        coming.set(port, held);
        arrived.add(port);
        const name = keptName(port);
        const face = faceFor(useDevices.getState(), name);
        let node: string | null = null;
        let cards: string[] = [];
        let brings = '';
        const answer = await binding.applyEdit((model, reserved) => {
            const { nodes, selectedNodeIds } = useGraphStore.getState();
            const chosen = new Set([...selectedNodeIds, ...useEditingContextStore.getState().viewports.arrangement.selection.trackIds.map((track) => songId(track))]);
            // Where the cards are on screen: some have no place in the song yet.
            const overlay = { ...emptyOverlay(), positions: new Map([...nodes].filter(([id]) => splitStoreId(id).holder === null).map(([id, { position }]) => [id, position])) };
            const { here } = useDevices.getState();
            const known = new Map(midiNodes(session)
                .filter((one) => one.name && splitStoreId(one.id).holder === null)
                .map((one) => [one.id, { face: faceFor(useDevices.getState(), one.name), gone: !here.some((other) => nameMatches(one.name, other)) }]));
            const made = arriveLines(model, overlay, name, face, chosen, reserved, known, byKey);
            node = made?.node ?? null;
            // The instrument it brought has its recording to fetch in a page.
            brings = made?.lines.flatMap((line) => /^node \S+ (instrument\.\S+)/.exec(line)?.[1] ?? [])[0] ?? '';
            // What stands between two cables has no place, and no card.
            const placed = new Set(made?.lines.flatMap((line) => /^layout node (\S+) place /.exec(line)?.[1] ?? []));
            cards = made?.lines.flatMap((line) => /^node (\S+) /.exec(line)?.[1] ?? []).filter((id) => placed.has(id)) ?? [];
            return made?.lines ?? null;
        }, `Plug in ${face?.name ?? name}`, { together: true });
        coming.delete(port);
        if (!alive) return;
        if (!answer.ok) {
            // It may be only this once (a line another page's edit crossed): the next touch tries again.
            arrived.delete(port);
            log.warn(`${name} could not be put into the patch: ${answer.reasons.join('; ')}`);
            return;
        }
        bringPads();
        if (node && useCanvasNavigationStore.getState().currentViewNodeId === null) stepBackForCards([...new Set([node, ...cards])], new Map([[node, cardOf(face)]]));
        // The keys that brought it are still down: they sound now. So does the hit on a drum that did.
        const plays = node;
        const before = strikes;
        if (plays) onceHere(brings, () => {
            // Once more was played it would be heard as a wrong note.
            if (!alive || strikes !== before) return;
            for (const [key, bytes] of held) {
                pass(plays, bytes);
                const still = down.get(port)?.get(key);
                if (still) still.nodes.push(plays);
                else pass(plays, [bytes[0]!, key, 0]);
            }
        });
    };

    const came = (port: string) => {
        const { here } = useDevices.getState();
        setHere([...here, port]);
        arrived.delete(port);
        fresh.add(port);
        if (settle !== null) clearTimeout(settle);
        settle = setTimeout(() => {
            settle = null;
            const ports = [...fresh];
            const every = asked;
            fresh.clear();
            asked = false;
            void loadLibrary().then((library) => {
                if (!alive) return;
                for (const each of playedPorts(library, ports)) if (every || deviceOf(library, each)) void arrive(each);
            });
        }, TOGETHER_MS);
    };

    const went = (port: string) => {
        // Pulled out with keys down: they are let go, as the engine does for its own devices.
        const release = passes(port) ? pass : light;
        for (const { bytes, nodes } of down.get(port)?.values() ?? []) for (const id of nodes) release(id, [bytes[0]!, bytes[1]!, 0]);
        down.delete(port);
        setHere(useDevices.getState().here.filter((name) => name !== port));
        fresh.delete(port);
        arrived.delete(port);
        sent.delete(port);
    };

    /** Knobs turned and not yet written: by node, by output, what they give. */
    const turned = new Map<string, Map<string, number>>();
    /** Those a hand moved a moment ago, each listened to: a knob takes its dial along from where that is, so only the engine knows what it gives. */
    const moving = new Map<string, { off: () => void; at: number }>();
    let resting: ReturnType<typeof setTimeout> | null = null;
    const writePlaces = (id: string, values: ReadonlyMap<string, number>) => {
        const { holder, local } = splitStoreId(id);
        void binding.applyEdit((model) => {
            const map = readMap(textOf(model, local, 'map'));
            for (const [output, value] of values) {
                const entry = map.get(output);
                if (entry && entry.start !== null) map.set(output, { ...entry, start: value });
            }
            const written = writeMap(map);
            return written && written !== textOf(model, local, 'map') ? [`set ${local}.map ${quoteText(written)}`] : null;
        }, 'Turn', { record: false, holder });
    };
    const writeTurned = () => {
        if (resting !== null) clearTimeout(resting);
        resting = null;
        for (const { off } of moving.values()) off();
        moving.clear();
        for (const [id, values] of turned) writePlaces(id, values);
        turned.clear();
    };
    const rests = () => {
        if (resting !== null) clearTimeout(resting);
        resting = setTimeout(writeTurned, RESTS_MS);
    };
    const follow = (id: string, output: string, start: number | null) => {
        rests();
        const ref = `${id}.${output}`;
        const known = moving.get(ref);
        if (known) {
            known.at = performance.now();
            return;
        }
        const control = { at: performance.now(), off: () => {} };
        moving.set(ref, control);
        control.off = binding.hub.heed(ref, (said) => {
            const values = turned.get(id) ?? new Map<string, number>();
            const value = Number(said);
            const before = values.get(output) ?? start;
            // Once the hand rests, a line of the song takes the knob along: that is no hand.
            if (!Number.isFinite(value) || value === before || performance.now() - control.at > HAND_MS) return;
            turned.set(id, values.set(output, value));
            if (before !== null) tellTurned(binding, id, output, value, before);
            rests();
        });
    };
    followed.set(binding, { follow, settle: () => { if (turned.size) writeTurned(); } });
    offs.push(() => followed.delete(binding));
    const turn = (id: string, map: string, heard: Heard) => {
        for (const [output, entry] of readMap(map)) {
            const source = readSource(entry.source);
            // What a pad gives while it is down is no place it stays at.
            if (entry.start !== null && (heard.what !== 'note' || entry.toggle) && source && hears(source, heard)) follow(id, output, entry.start);
        }
    };

    /** What the buttons of a device press: as its card has it, or as it comes. */
    const doesOf = (written: string | null, port: string): Does => readDoes(written ?? faceFor(useDevices.getState(), port)?.does ?? '');

    /** How often a control moved while one dial was held: a brush past a knob is no wish. */
    let moved = { dial: null as ReturnType<typeof heldDial>, control: -1, times: 0, left: new Map<string, number>() };
    /** When a control last moved, while they are learned. */
    const movedAt = new Map<string, number>();
    /** Hold a dial on the screen and move a control: that control turns it from now on, and nothing else. Whether a pad was hit for that: then it presses nothing. */
    const join = (id: string, map: string, does: Does, heard: Heard): boolean => {
        const dial = heldDial();
        const { learning } = useDevices.getState();
        if (learning && heard.what !== 'note') {
            // Dials pressed one after the other: a control still on its way from the last one is not meant for this one.
            const [key, now] = [`${id} ${heard.what} ${heard.number}`, performance.now()];
            const still = now - (movedAt.get(key) ?? -Infinity) >= STILL_MS;
            movedAt.set(key, now);
            if (!still && moved.dial !== dial) return false;
        }
        const { local, holder } = splitStoreId(id);
        if (!dial || splitStoreId(dial.node).holder !== holder) return false;
        const level = scopeOf(binding.model(), session.insides, holder);
        const controls = level ? controlsOf(level.model, local) : [];
        const control = controlFor(controls, heard);
        if (!level || control < 0 || controls[control]![0] === 'keys') return false;
        const [target, type] = [level.model.patch.nodes.get(splitStoreId(dial.node).local), controls[control]![0]];
        const input = level.model.kinds.get(target?.kind ?? '')?.in.find(({ name }) => name === dial.port);
        const presses = input?.flow === 'event' && input.type === 'trigger';
        // A pad that hits a switch or a button means it at once.
        const hit = (type === 'pad' || type === 'button') && input !== undefined && (presses || isOnOff(input));
        // A knob presses nothing.
        if (presses && !hit) return false;
        if (heard.what === 'note' ? !hit || heard.raw === 0 : hit && !pressed(heard)) return false;
        moved = moved.dial === dial && moved.control === control ? { ...moved, times: moved.times + 1 } : { dial, control, times: 1, left: new Map(turned.get(id)) };
        if (moved.times !== (hit ? 1 : 3)) return hit;
        const outputs = outputsOf(controls, readMap(map), control)[control]!;
        const into = level.model.patch.wires.get(holdOf(level.model.patch, `${splitStoreId(dial.node).local}.${dial.port}`));
        // A pad presses a button through what makes a press of a number.
        const now = presses && into ? level.model.patch.wires.get(`${splitRef(into)[0]}.value`) ?? into : into;
        if (outputs.some((output) => now === `${local}.${output}`)) {
            // The pad that switches it already lets go of it, as one does of a button.
            const { connections, removeConnection } = useGraphStore.getState();
            const wire = hit && [...connections].find(([, { targetNodeId, targetPortId }]) => targetNodeId === dial.node && targetPortId === dial.port);
            if (!wire) {
                // Nothing to change, and nothing to wait for.
                if (learning) heldIsJoined();
                return hit;
            }
            removeConnection(wire[0]);
            heldIsJoined();
            return true;
        }
        if (!outputs.length) return hit;
        if (hit) {
            useDevices.setState((state) => ({ first: { ...state.first, [id]: control } }));
            const source = controls[control]![2];
            const { addConnection, beginGesture, endGesture } = useGraphStore.getState();
            // It has one job: what it did until now it does no more, and one undo gives that back.
            beginGesture();
            try {
                withNoPress(level.model, local, source, holder, binding.applyEdit((model) => {
                    const kept = new Map([...does].filter(([, other]) => !sameSource(other, source)));
                    return [...letGo(model, local, source), ...(kept.size === does.size ? [] : [`set ${local}.does ${quoteText(writeDoes(kept))}`])];
                }, 'Connect', { holder, inGesture: true }));
                addConnection(id, outputs[0]!, dial.node, dial.port);
            } finally {
                endGesture();
            }
            heldIsJoined();
            // The pad begins the take in the engine, too late to open a closed microphone: it is opened now.
            if (!holder && (target?.kind === LOOPER_KIND || target?.kind === RECORDER_KIND)) void openInputFor(session, dial.node);
            return true;
        }
        const to = `${splitStoreId(dial.node).local}.${dial.port}`;
        // Where it was left before the dial was held is where that goes back to, by undo too.
        writePlaces(id, moved.left);
        let taken = false;
        void binding.applyEdit((model) => {
            const lines = takenTo(model, local, controls, controls[control]!, to);
            taken = !('refused' in lines);
            return 'refused' in lines ? null : lines;
        }, 'Connect', { together: true, holder }).then(({ ok }) => {
            if (!ok || !taken) return;
            if (heldDial() === dial) heldIsJoined();
            // What it gave on its way here was for the dial it left.
            for (const output of outputs) {
                turned.get(id)?.delete(output);
                moving.get(`${id}.${output}`)?.off();
                moving.delete(`${id}.${output}`);
            }
        });
        return false;
    };

    /**
     * The hit that gives a pad another job reaches the engine by its old cable
     * first. The take it begins there is called off once the cable is gone
     * (`edit`); one that went on before goes on.
     */
    const withNoPress = (level: CoreModel, local: string, source: string, holder: string | null, edit: Promise<unknown>): void => {
        if (holder) return;
        const { nodes, wires } = level.patch;
        const left = letGo(level, local, source).flatMap((line) => (line.startsWith('unwire ') ? [splitRef(line.slice('unwire '.length))[0]] : []));
        // A pad presses through what makes a press of a number.
        const pressed = [...left, ...[...wires].flatMap(([to, from]) => (left.includes(splitRef(from)[0]) ? [splitRef(to)[0]] : []))];
        const on = pressed.filter((node) => nodes.get(node)?.kind === LOOPER_KIND && !takesNow(LOOPER_KIND, node));
        for (const node of new Set(on)) void edit.then(async () => {
            if (records(await askNow(session, `${node}.state`))) await session.fire(`${node}.undo`);
        });
    };

    /** Hold a button on the screen and hit a pad, a button or the pedal: that presses it from now on, and hit once more it does not. */
    const joinButton = (word: string, id: string, does: Does, port: string, heard: Heard): void => {
        const { local, holder } = splitStoreId(id);
        const level = scopeOf(binding.model(), session.insides, holder);
        const controls = level ? controlsOf(level.model, local) : [];
        const [type, , source] = controls[controlFor(controls, heard)] ?? (heard.what === 'cc' && String(heard.number) === PEDAL ? ['button', '', PEDAL] as const : []);
        if (!level || !source || (type !== 'pad' && type !== 'button')) return;
        heldIsJoined();
        forgetPadsBefore(port);
        withNoPress(level.model, local, source, holder, binding.applyEdit((model) => [...letGo(model, local, source), `set ${local}.does ${quoteText(writeDoes(boundTo(does, word, source)))}`], 'Connect', { holder }));
    };

    /** What was pressed on a device presses its button on the screen: once, however many cards hear it. */
    const pressButtons = (nodes: ReturnType<typeof midiNodes>, port: string, heard: Heard): void => {
        if (!pressed(heard)) return;
        const word = heldButton();
        const done = new Set<string>();
        for (const { id, does: written } of nodes) {
            const does = doesOf(written, port);
            if (word) joinButton(word, id, does, port, heard);
            else for (const [each, source] of does) if (!done.has(each) && hears(readSource(source)!, heard)) {
                done.add(each);
                press(each, does);
            }
        }
    };

    /** Devices no one drew, with controls found since they came: like a known one's, those take the dials still free. */
    const learning = new Map<string, { keys: boolean }>();
    let offering: ReturnType<typeof setTimeout> | null = null;
    const offerDials = () => {
        offering = null;
        const state = useDevices.getState();
        for (const [port, { keys }] of learning) {
            if (deviceOf(state.library, port)?.height !== undefined) continue;
            for (const { id } of midiNodes(session).filter(({ name }) => nameMatches(name, port))) {
                const { holder, local } = splitStoreId(id);
                void binding.applyEdit((model, reserved) => {
                    const face = faceFor(useDevices.getState(), textOf(model, local, 'name'));
                    const plays = keys ? takeKeys(model, local, reserved) : [];
                    const lines = face ? [...plays, ...takeDials({ ...model, patch: patchAfter(model.patch, plays) }, local, face)] : [];
                    return lines.length ? lines : null;
                }, 'Connect', { together: true, holder });
            }
        }
        learning.clear();
    };

    /** The map each node had when it was last looked at: read once, not with every message. */
    const looked = new Map<string, string>();
    /** A control that sends another number in the device's other mode is heard by both from now on. */
    const widen = (id: string, map: string) => {
        if (looked.get(id) === map) return;
        // Only once: a pad that is let go of here stays so.
        const first = !looked.has(id);
        looked.set(id, map);
        const { holder, local } = splitStoreId(id);
        void binding.applyEdit((model) => {
            const wide = widened(readMap(textOf(model, local, 'map')), controlsOf(model, local));
            // One that came before its own buttons were known gets what they press, and what the song before put on its pads.
            const does = doesHere(model, local, first);
            const lines = [...(wide ? [`set ${local}.map ${quoteText(writeMap(wide))}`] : []), ...(does !== null ? [`set ${local}.does ${quoteText(does)}`] : [])];
            return lines.length ? lines : null;
        }, 'Turn', { record: false, holder });
    };

    /** What the song before put on the pads of a device is on them before one is hit. */
    const bringPads = () => {
        if (!alive || !useDevices.getState().library.length) return;
        for (const { id, name, map } of midiNodes(session)) if (name && padsBefore(name).size) widen(id, map);
    };
    offs.push(session.on('loaded', bringPads));

    const heardFrom = (port: string, bytes: number[]) => {
        const heard = readMessage(bytes);
        if (!heard) return;
        const nodes = midiNodes(session).filter(({ name, any }) => any || hearsPort(name, port));
        if (triesKey(heard)) {
            // It plays what is looked at in the search: no card comes for it, and nothing it is joined to moves.
            for (const { id } of nodes) light(id, bytes);
            return tellHeard(port, heard);
        }
        for (const { id } of nodes) (passes(port) ? pass : light)(id, bytes);
        if (heard.what === 'note') {
            if (heard.raw) strikes++;
            const keys = down.get(port) ?? new Map<number, { bytes: number[]; nodes: string[] }>();
            down.set(port, keys);
            if (heard.raw) keys.set(heard.number, { bytes, nodes: nodes.map(({ id }) => id) });
            else keys.delete(heard.number);
        }
        const state = useDevices.getState();
        const named = nodes.filter(({ any }) => !any);
        if (state.library.length && (named.length || playedPorts(state.library, state.here).includes(port))) {
            for (const { id, map } of named) widen(id, map);
            const key = deviceKey(state.library, port);
            const had = state.learned[key] ?? [];
            if (!sent.has(port)) sent.set(port, new Map());
            const now = touched(deviceOf(state.library, port), namesIn(port).whole, had, sent.get(port)!, heard, state.drawn[key]);
            if (now !== had) {
                keepLearned(key, now);
                const keys = (controls: readonly Control[]) => controls.some(([type]) => type === 'keys');
                learning.set(port, { keys: learning.get(port)?.keys || (keys(now) && !keys(had)) });
                if (offering !== null) clearTimeout(offering);
                offering = setTimeout(offerDials, RESTS_MS);
            }
            if (!named.length) {
                // A pad the song before gave a button presses it here too, also with the touch that brings its device; not while a button is held for it.
                const does = padsBefore(port);
                const word = !arrived.has(port) && pressed(heard) && !heldButton() && [...does].find(([, source]) => hears(readSource(source)!, heard))?.[0];
                const key = heard.what === 'note' && heard.raw > 0;
                // Taken away, it stays away until it is played: a key is there to be heard, a brush past a knob is not.
                if (key && !coming.has(port)) arrived.delete(port);
                // What drums say of a pedal or of where they are hit comes before the hit, and does not say yet that they are drums.
                const before = heard.what === 'cc' && heard.channel === DRUM_CHANNEL && !deviceOf(state.library, port);
                if (!arrived.has(port) && (key || (heard.what !== 'note' && !before))) void arrive(port, key);
                if (word) press(word, does);
                const held = coming.get(port);
                if (held && !word && heard.what === 'note') {
                    if (heard.raw) held.set(heard.number, bytes);
                    // A drum is let go of at once, and rings on.
                    else if (heard.channel !== DRUM_CHANNEL) held.delete(heard.number);
                }
            }
        }
        let joined = false;
        for (const { id, map, does } of named) {
            joined = join(id, map, doesOf(does, port), heard) || joined;
            turn(id, map, heard);
        }
        if (!joined) pressButtons(named, port, heard);
        tellHeard(port, heard);
    };

    /** A card that grows with what is learned of its device grows to the left, away from what it plays. */
    offs.push(useDevices.subscribe((now, before) => {
        if (now.learned === before.learned && now.drawn === before.drawn) return;
        const { nodes, moveNodes } = useGraphStore.getState();
        for (const { id, name } of midiNodes(session)) {
            const [face, was] = [faceFor(now, name), faceFor(before, name)];
            const at = nodes.get(id)?.position;
            if (!face || !was || !at) continue;
            const wider = drawnSize(face).width - drawnSize(was).width;
            if (!wider) continue;
            moveNodes(new Map([[id, { x: at.x - wider, y: at.y }]]), { record: false });
            if (wider > 0 && splitStoreId(id).holder === useCanvasNavigationStore.getState().currentViewNodeId) requestAnimationFrame(() => stepBackForCards([id], new Map([[id, cardOf(face)]])));
        }
    }));

    void loadLibrary().then(bringPads).catch((error: unknown) => log.warn(`the device library could not be read: ${String(error)}`));

    if (web) {
        let known = new Set<string>();
        const listen = () => {
            const access = webMidi()?.access;
            if (!access) return;
            for (const input of access.inputs.values()) {
                const { name, state } = input;
                if (state === 'disconnected' || !name) continue;
                input.onmidimessage = (event) => {
                    if (event.data) heardFrom(name, [...event.data]);
                };
            }
            const now = new Set(pluggedIn(access.inputs));
            // Those there when MIDI was allowed by a press arrive too: the press asked for them.
            for (const name of now) if (!known.has(name)) came(name);
            for (const name of known) if (!now.has(name)) went(name);
            known = now;
            useDevices.setState({ outputs: pluggedIn(access.outputs) });
        };
        const start = (before: boolean) => {
            const access = webMidi()?.access;
            if (!access) return;
            // Devices that were here before this patch opened wait for a hand; a person who was asked for them wants them now.
            if (before) {
                known = new Set(pluggedIn(access.inputs));
                setHere([...known]);
            } else asked = true;
            access.onstatechange = () => listen();
            listen();
        };
        const onAccess = useDevices.subscribe((state, before) => {
            if (state.access === 'on' && before.access !== 'on') start(webMidi()?.quiet ?? true);
        });
        offs.push(onAccess, () => {
            const access = webMidi()?.access;
            if (!access) return;
            access.onstatechange = null;
            for (const input of access.inputs.values()) input.onmidimessage = null;
        });
        if (webMidi()) start(true);
        else void openWebMidi(false);
    } else {
        useDevices.setState({ access: 'engine' });
        const hear = async () => {
            const answer = await session.request('hear on');
            if (!answer.ok || !alive) return;
            const inputs = await session.midiInputs();
            if (alive && inputs) setHere([...useDevices.getState().here, ...pads, ...inputs.map(({ name }) => name)]);
        };
        offs.push(
            session.on('midi', (how, name) => {
                if (how === 'opened') came(name);
                else if (how === 'here') setHere([...useDevices.getState().here, name]);
                else went(name);
            }),
            session.on('heard', heardFrom),
            session.on('status', (status) => {
                if (status === 'live') void hear();
                else setHere([...pads]);
            }),
        );
        if (session.status === 'live') void hear();
    }
    offs.push(followButtons(), followGamepads({
        came: (port) => {
            pads.add(port);
            came(port);
        },
        went: (port) => {
            went(port);
            pads.delete(port);
        },
        heard: heardFrom,
    }));

    return () => {
        alive = false;
        if (settle !== null) clearTimeout(settle);
        if (resting !== null) clearTimeout(resting);
        for (const { off } of moving.values()) off();
        if (offering !== null) clearTimeout(offering);
        for (const off of offs) off();
        setHere([]);
    };
}

/** The controls a `midi.in` of a level has: what the library and touching it said of the device it hears. */
export function controlsOf(model: CoreModel, id: string): readonly Control[] {
    return faceFor(useDevices.getState(), textOf(model, id, 'name'))?.controls ?? [];
}

/** The output that turns an input for a fader between two moods, by its store id: there the hand turns the dial, and the fader keeps it (`morph.ts`). */
export function heldBy(binding: CoreGraphBinding, node: string, from: string): string | null {
    const level = scopeOf(binding.model(), binding.session.insides, splitStoreId(node).holder);
    return level && morphAt(level.model, from) ? `${level.prefix}${from}` : null;
}

/** What turns an input when a control of a device does, read off the wire into it: `null` where none does. */
export function turnedBy(binding: CoreGraphBinding, node: string, from: string): { from: string; turn: (value: number) => void } | null {
    const { holder } = splitStoreId(node);
    const at = from.lastIndexOf('.');
    const [local, output] = [from.slice(0, at), from.slice(at + 1)];
    const level = scopeOf(binding.model(), binding.session.insides, holder);
    const source = level?.model.patch.nodes.get(local);
    if (!level || !isMappedOutput(source?.kind, output)) return null;
    const entry = readMap(textOf(level.model, local, 'map')).get(output);
    return entry ? { from: `${level.prefix}${from}`, turn: (value) => turnControl(binding, `${level.prefix}${local}`, output, entry, value) } : null;
}
