/**
 * The port DOM contract, for every card with a face of its own.
 *
 * `NodeCanvas` finds a socket with `[data-node-id="…"][data-port-id="…"]` and
 * takes its bounding box centre — that one query is how a cable knows where to
 * land and how a drag knows what it grabbed. It is the most load-bearing DOM in
 * the app, and it is spread across ~20 bespoke faceplates that each emit their
 * own markers.
 *
 * So this shows one node of every kind in the face table (`core/faces.ts`), a
 * group and its two panels, renders each once, and asserts (1) that
 * every port a node advertises is reachable through that query, and (2) that the
 * marker is — or wraps — an `.oj-port` socket carrying `data-port-type`: one
 * socket language, no faceplate left behind. A node type that renders a port the
 * canvas cannot find is a node you cannot plug anything into.
 */
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeWrapper } from '../NodeWrapper';
import { closePatch, GROUP, openPatch, shown, showPatch } from '../../../core/__tests__/corePatch';
import { FACE_TABLE } from '../../../core/faces';

const KINDS = [...new Set(FACE_TABLE.map((face) => face.kind))];
const idOf = (kind: string) => kind.replace('.', '-');
/** The cards of a group: its own, and its two panels, seen from inside. */
const GROUPS = ['group', 'group/:inputs', 'group/:outputs'];

/** Ports with no socket on their card, so no hand can plug into them. This list may only get shorter. A speaker's `bars` gets its socket once something is wired into `keep`. */
const NO_SOCKET = new Set(['audio-out.mute', 'audio-out.bars', 'audio-out.peak_left', 'audio-out.peak_right', 'audio-out.rms_left', 'audio-out.rms_right']);

async function renderCard(id: string) {
    // With the engine attached, as a dial's socket comes from what the engine says of the kind. The fake one has no groups.
    if (GROUPS.includes(id)) showPatch(['node group group.1'], [GROUP]);
    else await openPatch(KINDS.map((kind) => `node ${idOf(kind)} ${kind}`));
    const node = shown(id);
    const { container } = render(<NodeWrapper node={node} />);
    const marker = (portId: string) => container.querySelector(`[data-node-id="${CSS.escape(id)}"][data-port-id="${CSS.escape(portId)}"]`);
    return { node, container, marker };
}

afterEach(() => {
    cleanup();
    closePatch();
});

describe('port DOM contract', () => {
    it.each([...KINDS.map(idOf), ...GROUPS])('%s: the canvas can find every port it advertises, and each is the shared socket', async (id) => {
        const { node, container, marker } = await renderCard(id);
        expect(container.firstElementChild).not.toBeNull();
        expect(node.ports.length).toBeGreaterThan(0);
        for (const port of node.ports) {
            if (NO_SOCKET.has(`${id}.${port.id}`)) {
                expect(marker(port.id), `${id}: "${port.id}" has a socket now: take it off the list`).toBeNull();
                continue;
            }
            const found = marker(port.id);
            expect(found, `${id}: no DOM marker for port "${port.id}"`).not.toBeNull();
            expect(found!.getAttribute('data-port-type'), `${id}: port "${port.id}" is missing data-port-type`).toBe(port.type);
            // Either the marker IS the socket, or it is a playable surface that embeds one.
            const isSocket = found!.classList.contains('oj-port') || found!.querySelector('.oj-port') !== null;
            expect(isSocket, `${id}: port "${port.id}" renders no .oj-port well`).toBe(true);
        }
    });
});
