/** Words of a table, separated by commas: one can be two. */
export const listed = (words: string): string[] => words.split(',').map((word) => word.trim());
