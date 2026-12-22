// Who can perceive (docs/10 §5.1f): a present character who is asleep or unconscious hears nothing, gets no brief
// and is never called; waking and falling asleep are told to them.

export const AWARENESS = ['awake', 'asleep', 'unconscious'] as const;
export type Awareness = (typeof AWARENESS)[number];

/** Read an AI's or a user's word for awareness leniently; undefined when it means none of them. */
export function normalizeAwareness(raw: unknown): Awareness | undefined {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (/^(awake|woken|wakes?|woke|conscious|up|alert|comes? to|came to)\b/.test(s)) return 'awake';
  if (/^(asleep|sleep|sleeping|dozing|dozes|napping|dreaming)\b/.test(s)) return 'asleep';
  if (/^(unconscious|knocked out|ko|out cold|fainted|faints?|passed out|passes out|insensible|comatose|stunned senseless)\b/.test(s)) return 'unconscious';
  return undefined;
}

/** What a character's own thread is told when it changes. */
export function awarenessNote(from: Awareness, to: Awareness): string {
  if (to === 'asleep') return from === 'unconscious' ? 'You drift from unconsciousness into sleep.' : 'You fall asleep.';
  if (to === 'unconscious') return 'You lose consciousness.';
  return from === 'unconscious' ? 'You come to.' : 'You wake up.';
}

/** How others present see it, and how the narrator's sheet shows it. */
export const AWARENESS_SEEN: Record<Exclude<Awareness, 'awake'>, string> = { asleep: 'asleep', unconscious: 'unconscious' };

// ---- Where everyone is (docs/10 §5.1g) ----

/** here: in the scene · nearby: not in the room, but within earshot or a step away · away: elsewhere. */
export const PLACES = ['here', 'nearby', 'away'] as const;
export type Place = (typeof PLACES)[number];

/** Read a word for a place leniently; undefined when it means none of them. */
export function normalizePlace(raw: unknown): Place | undefined {
  const s = String(raw ?? '').trim().toLowerCase();
  if (/^(here|present|stays?|staying|in the (room|scene)|with (you|the player)|arriv|came back|returns?|returned)/.test(s)) return 'here';
  if (/^(near|next room|next door|adjacent|outside|within earshot|in earshot|close by)/.test(s)) return 'nearby';
  if (/^(away|gone|left|leaves?|elsewhere|absent|exit|not here|far)/.test(s)) return 'away';
  return undefined;
}

/** One line of the narrator's roll call: where someone is as the round ends, and how they are. */
export interface RollEntry {
  place?: Place;
  /** Where, in a few words ("in the kitchen"), for someone not here. */
  where?: string;
  awareness?: Awareness;
  /** Their condition now; absent when it didn't change. */
  state?: string;
  /** Someone nearby who overheard what was said. */
  hears?: boolean;
}

const UNCHANGED = /^(same|unchanged|no change|as before|none|n\/a|-|—|\.\.\.|…)?\.?$/i;

function parseRollEntry(raw: unknown): RollEntry {
  if (typeof raw === 'string') {
    const place = normalizePlace(raw);
    const awareness = normalizeAwareness(raw);
    return { ...(place ? { place } : {}), ...(awareness ? { awareness } : {}) };
  }
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '');
  const place = normalizePlace(r.place);
  const awareness = normalizeAwareness(r.awareness);
  const where = text(r.where).slice(0, 80);
  const state = text(r.state);
  return {
    ...(place ? { place } : {}),
    ...(where && !UNCHANGED.test(where) ? { where } : {}),
    ...(awareness ? { awareness } : {}),
    ...(state && !UNCHANGED.test(state) ? { state } : {}),
    ...(r.hears === true ? { hears: true } : {}),
  };
}

/** The roll call: { "#marta": { place, … } }, a map to a bare word, or a list with "who". */
export function parseRoll(raw: unknown): Record<string, RollEntry> {
  const out: Record<string, RollEntry> = {};
  if (Array.isArray(raw)) {
    for (const x of raw) if (x && typeof x === 'object' && typeof (x as { who?: unknown }).who === 'string') out[(x as { who: string }).who] = parseRollEntry(x);
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) out[k] = parseRollEntry(v);
  }
  return out;
}

/** What a character's own thread is told when it is no longer in the scene. */
export function leftNote(place: Exclude<Place, 'here'>, where: string): string {
  return place === 'nearby' ? `You are no longer in the room with the others: you are nearby${where ? ` (${where})` : ''}.` : `You are no longer with the others${where ? ` (${where})` : ''}.`;
}
