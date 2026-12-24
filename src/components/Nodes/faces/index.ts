/**
 * The panels `faces/<kind>.tsx`, each the default export of its file and found
 * by its name: a new kind adds its own and touches no other. How much room it
 * takes is in the kind's card (`src/core/cards`).
 */

import type { ComponentType, ReactNode } from 'react';
import type { GraphNode } from '../../../engine/types';
import type { Socket } from '../DeviceFace';

export interface FaceProps {
    node: GraphNode;
    kind: string;
    /** What makes an element the socket of an output. */
    socket?: Socket;
    /** The output sockets a card draws on its picture's edge. */
    sockets?: ReactNode;
}

export const FACES: Readonly<Record<string, ComponentType<FaceProps>>> = Object.fromEntries(
    Object.entries(import.meta.glob<ComponentType<FaceProps>>('./*.*.tsx', { eager: true, import: 'default' })).map(([file, face]) => [file.slice('./'.length, -'.tsx'.length), face]),
);
