/** Around a button of a card that presses the input `port`: held, or waiting while controls are learned, it is put on the pad that is hit. */

import type { ReactNode } from 'react';
import { holdDial } from '../../midi/deviceStore';

export function TakesPad({ node, port, children }: { node: string; port: string; children: ReactNode }) {
    return <span style={{ display: 'contents' }} data-dial={port} onPointerDownCapture={(event) => {
        if (holdDial(node, port, event.currentTarget)) event.stopPropagation();
    }}>{children}</span>;
}
