import { createContext, useContext, type ReactNode } from 'react';

/**
 * The socket of an input, for the control that sets it: a dial draws it under
 * itself, a row before its name. The card (`NodeWrapper.tsx`) gives it for the
 * inputs its face draws (`core/faceInputs.ts`) and lists the others itself.
 */
export const SocketContext = createContext<(port: string) => ReactNode>(() => null);

export const useSocket = (port: string): ReactNode => useContext(SocketContext)(port);
