const plain = (words: string) => words.toLowerCase().replace(/[-_/.\s]+/g, ' ');

/** Whether each word that is typed is somewhere in what a thing is called, in any order: "neon high". */
export const fits = (typed: string, called: string): boolean => plain(typed).trim().split(' ').every((word) => plain(called).includes(word));
