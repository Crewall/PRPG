// What was actually said (docs/10 §5.2): the storyteller shapes the characters' lines into one scene, so the words
// everyone remembers are the ones in the prose, as the round block's "said" records them, not the ones declared.

export interface SaidLine {
  /** Who says it: a #handle as written in the block, or an object id once resolved ('player' for the player). */
  from: string;
  /** Whom it is for, as written ("#kael", "#a, #b", "everyone"). */
  to?: string;
  say: string;
}

/** The block's "said": [{ who, to, text }] (leniently: "from"/"by", "say"/"line"). Undefined when it wasn't given. */
export function parseSaid(raw: unknown): SaidLine[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const str = (...xs: unknown[]) => (xs.find((x) => typeof x === 'string' && x.trim()) as string | undefined)?.trim() ?? '';
  const out: SaidLine[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const from = str(r.who, r.from, r.by);
    const say = str(r.text, r.say, r.line).replace(/^["“”«»„]+|["“”«»„]+$/g, '').trim();
    const to = str(Array.isArray(r.to) ? r.to.filter((t) => typeof t === 'string').join(', ') : r.to);
    if (from && say) out.push({ from, say, ...(to ? { to } : {}) });
  }
  return out;
}

/** Only the words: case, punctuation and quotes aside. */
export const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
export const sameWords = (a: string, b: string) => wordsOf(a).join(' ') === wordsOf(b).join(' ');

/** Are these words in the prose? Exactly, or split up by narration ("Two silver," she says, "in advance."). */
export function inProse(line: string, prose: string): boolean {
  const words = wordsOf(line);
  if (!words.length) return false;
  const all = wordsOf(prose);
  if (` ${all.join(' ')} `.includes(` ${words.join(' ')} `)) return true;
  // In order, with at most a little narration in between: nearly every word must be found.
  let at = 0;
  let found = 0;
  for (const w of words) {
    const next = all.indexOf(w, at);
    if (next < 0 || (found > 0 && next - at > 40)) continue;
    at = next + 1;
    found++;
  }
  return found / words.length >= 0.8;
}

/** What a speaker is told when its words came out differently from what it declared; undefined when they didn't. */
export function speechNote(declared: string, final: string[]): string | undefined {
  const said = final.join(' ');
  if (sameWords(declared, said)) return undefined;
  if (!said) return `What you meant to say went unsaid: "${declared.trim()}"`;
  return `What you actually said: ${final.map((x) => `"${x}"`).join(' … ')}`;
}
