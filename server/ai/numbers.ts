const WORDS: Record<string, number> = {
  zero: 0, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, century: 100, double: 2, triple: 3, treble: 3, hat: 3, dozen: 12,
  fours: 4, sixes: 6, twos: 2, threes: 3, fifties: 50, centuries: 100, first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
};
// Cricket names that contain a number word but claim no figure.
const NOT_NUMBERS = /\b(third man|second slip|first slip|hat[- ]?trick ball|silly point)\b/gi;

/** Every number a text claims, whether as digits or as a word. "one" is left out: it is usually a pronoun. */
export function numbersIn(text: string): number[] {
  const cleaned = text.replace(NOT_NUMBERS, " ");
  const digits = [...cleaned.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const words = [...cleaned.toLowerCase().matchAll(/[a-z]+/g)].map((m) => WORDS[m[0]]).filter((n) => n !== undefined);
  return [...digits, ...words];
}

/** True when the text claims no number that is missing from the allowed list. */
export function onlyUses(text: string, allowed: Iterable<number>): boolean {
  const set = new Set(allowed);
  return numbersIn(text).every((n) => set.has(n));
}
