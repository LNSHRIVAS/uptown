/**
 * A scenario's description split into its first sentence and the rest,
 * for the picker's one line with "more". A sentence ends at ". ", "! " or
 * "? " followed by a capital letter or a digit, so "e.g. the" or "1.5 ms"
 * do not end one.
 */
export function splitDescription(text: string): {
  readonly first: string;
  readonly rest: string;
} {
  const t = text.trim();
  const m = /[.!?](\s+)(?=[A-Z0-9])/.exec(t);
  if (m === null) return { first: t, rest: "" };
  const end = m.index + 1;
  return { first: t.slice(0, end), rest: t.slice(end + m[1]!.length) };
}
