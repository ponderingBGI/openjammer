/** The words of an XML file, one element after another. */

type Said = string | number | boolean | undefined;

const SPELLED: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': ' ', '\t': ' ' };
/** Words as they stand in an element. */
export const escaped = (words: string): string => words.replace(/[&<>"\n\t]/g, (sign) => SPELLED[sign]!).replace(/\p{Cc}/gu, '');
/** A number as XML has it: never `1e-7`, and no longer than it says something. */
const plain = (value: number): string => String(Number(value.toFixed(9)));

/** One element: what is undefined is left out, of its attributes as of what is in it. */
export function tag(name: string, attributes: Readonly<Record<string, Said>>, ...inside: Array<string | undefined>): string {
    const words = Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${typeof value === 'number' ? plain(value) : escaped(String(value))}"`])).join('');
    const within = inside.filter((one) => one !== undefined).join('');
    return within ? `<${name}${words}>${within}</${name}>` : `<${name}${words}/>`;
}
