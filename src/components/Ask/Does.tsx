/** The last line of the field: what the thing it stands on is, and what the keys do to it. Nothing here is a surprise. */

import { Kbd } from '@openjammer/oj-ui';

export interface Doing { key: string; does: string }

export function Does({ about, keys }: { about?: string; keys: readonly Doing[] }) {
    return (
        <p className="ask-does">
            <span className="ask-does__about">{about}</span>
            {keys.map(({ key, does }) => <span key={key} className="ask-does__key"><Kbd>{key}</Kbd> {does}</span>)}
        </p>
    );
}
