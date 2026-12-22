import { z } from 'zod';
import { extractJson } from '../llm/jsonCall.ts';
import { clampWords } from './text.ts';
import type { VarOp, VarOpKind } from './variables.ts';
import { parseReview } from './thoughts.ts';
import { parseRoll } from './presence.ts';
import { parseSaid } from './said.ts';

// The round's contracts (docs/10 §6, §9): player input lanes, the character
// reply, the narrator's round block. AI output is parsed leniently — field by
// field, nulls tolerated — so one bad field never costs the whole round.

// ---- Player input (docs/10 §6) ----

/** One step of a declaration, in the order it was written (docs/10 §6): a line spoken, or an action tried. */
export interface Beat {
  kind: 'say' | 'do';
  text: string;
}

export interface PlayerDeclaration {
  /** Spoken words: text inside "…" (or “…”). Heard by the characters present. */
  say: string;
  /** Everything else: what the player tries to do. Only the narrator sees it. */
  do: string;
  /** Text inside ((…)): an out-of-character note to the narrator. */
  ooc: string;
  /** The same words and actions in the order they were typed (absent on older turns). */
  beats?: Beat[];
}

/** An action fragment as a beat: whitespace collapsed, stray punctuation at its edges dropped. */
const cleanDo = (x: string) => x.replace(/\s+/g, ' ').replace(/^[\s…,.;:!?-]+|[\s…,;:-]+$/g, '').trim();

/** The text split into ordered beats: quoted parts are lines spoken, the rest actions. */
export function beatsOf(text: string): Beat[] {
  const beats: Beat[] = [];
  const re = /["“]([^"”]*)["”]/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = cleanDo(text.slice(at, m.index));
    if (before) beats.push({ kind: 'do', text: before });
    if (m[1].trim()) beats.push({ kind: 'say', text: m[1].trim() });
    at = m.index + m[0].length;
  }
  const after = cleanDo(text.slice(at));
  if (after) beats.push({ kind: 'do', text: after });
  return beats;
}

/**
 * The spoken lines in order, each quoted, with "…" where something happened between them:
 * `"A room, please." … "And a meal."`. Falls back to the joined speech for declarations without beats.
 */
export function spokenLines(beats: Beat[] | undefined, say: string): string {
  if (!beats?.length) return say.trim() ? `"${say.trim()}"` : '';
  const out: string[] = [];
  let gap = false;
  for (const b of beats) {
    if (b.kind === 'do') gap = out.length > 0;
    else {
      out.push(`${gap ? '… ' : ''}"${b.text}"`);
      gap = false;
    }
  }
  return out.join(' ');
}

/** Do the beats mix words and actions (so their order matters)? */
export const mixedBeats = (beats: Beat[] | undefined) => !!beats && beats.some((b) => b.kind === 'say') && beats.some((b) => b.kind === 'do');

export function parsePlayerInput(text: string): PlayerDeclaration {
  const ooc: string[] = [];
  let rest = text.replace(/\(\(([\s\S]*?)\)\)/g, (_m, inner: string) => {
    ooc.push(inner.trim());
    return ' ';
  });
  const beats = beatsOf(rest);
  const say: string[] = [];
  rest = rest.replace(/["“]([^"”]*)["”]/g, (_m, inner: string) => {
    if (inner.trim()) say.push(inner.trim());
    return ' … ';
  });
  const doText = rest
    .replace(/(\s*…\s*)+/g, ' … ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s…,.;:]+|[\s…,;:]+$/g, '')
    .trim();
  return { say: say.join(' '), do: doText, ooc: ooc.filter(Boolean).join(' '), beats };
}

// ---- Lenient parsing helpers ----

/** Drop nulls (keys and array entries) so optional fields parse. */
export function stripNulls(x: unknown): unknown {
  if (Array.isArray(x)) return x.filter((v) => v !== null).map(stripNulls);
  if (x && typeof x === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (v !== null) out[k] = stripNulls(v);
    return out;
  }
  return x;
}

/** Parse an object field by field: valid fields kept, broken ones defaulted and reported. */
function parseFields<T extends z.ZodRawShape>(shape: T, raw: unknown): { value: z.infer<z.ZodObject<T>>; problems: string[] } {
  const cleaned = stripNulls(raw);
  const obj = (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) ? cleaned : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    const r = (schema as z.ZodTypeAny).safeParse(obj[key]);
    if (r.success) out[key] = r.data;
    else {
      problems.push(`${key}: ${r.error.issues[0]?.message ?? 'invalid'}`);
      out[key] = (schema as z.ZodTypeAny).safeParse(undefined).data;
    }
  }
  return { value: out as z.infer<z.ZodObject<T>>, problems };
}

const Str = z.string();
const VarEntry = z
  .object({
    key: z.string().min(1),
    who: z.string().optional(),
    /** Relation variables (docs/11 §4.9): toward whom. */
    to: z.string().optional(),
    set: z.unknown().optional(),
    delta: z.unknown().optional(),
    add: z.unknown().optional(),
    remove: z.unknown().optional(),
    toggle: z.unknown().optional(),
    why: z.string().optional(),
  })
  .passthrough();
export type VarEntry = z.infer<typeof VarEntry>;
/** A list that keeps its valid entries and drops broken ones. */
const listOf = <S extends z.ZodTypeAny>(item: S) =>
  z
    .array(z.unknown())
    .default([])
    .transform((xs) => xs.map((x) => item.safeParse(x)).filter((r) => r.success).map((r) => (r as z.SafeParseSuccess<z.infer<S>>).data));
/** Variable changes: a list of entries, or a map { "alarm": 2 } / { "alarm": { "delta": 1 } } as models sometimes write it. */
const VarList = z.preprocess(
  (raw) =>
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.entries(raw).map(([key, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? { key, ...v } : { key, set: v }))
      : raw,
  listOf(VarEntry),
);
const Remember = z.object({
  text: z.string().min(1),
  tags: z.array(z.string()).default([]),
  pin: z.boolean().default(false),
  kind: z.string().optional(),
  about: z.string().optional(),
  importance: z.union([z.number(), z.string()]).optional(),
  /** Expectations (docs/11 §5.11). */
  confidence: z.union([z.number(), z.string()]).optional(),
  hope: z.string().optional(),
  horizon: z.string().optional(),
  basis: z.union([z.string(), z.number()]).optional(),
});
/**
 * How expectations turned out (docs/11 §5.11): a list of { id, result, cause, why }, or a map { "t14": "met" }.
 * Kept as written; `parseOutcomes` reads it (and reports what it can't).
 */
const Outcomes = z.unknown().transform((x) => (x && typeof x === 'object' ? x : []));
const Revise = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  text: z.string().optional(),
  importance: z.union([z.number(), z.string()]).optional(),
  kind: z.string().optional(),
  tags: z.array(z.string()).optional(),
});
const Forget = z.union([z.string(), z.number()]).transform(String);
/** The verdicts on the thoughts shown this round (docs/11 §5.12): a list, or a map { "t3": "keep" }. */
const Review = z.unknown().transform(parseReview);

// ---- The character's reply (docs/10 §9.1) ----

const BeatEntry = z.object({ say: z.unknown().optional(), do: z.unknown().optional() }).passthrough();

/** A reply's `beats` ([{ "do": … }, { "say": … }]) as ordered beats; an entry with both keeps their written order. */
export function beatsFromEntries(entries: Record<string, unknown>[]): Beat[] {
  const out: Beat[] = [];
  for (const e of entries) {
    for (const k of Object.keys(e)) {
      const v = e[k];
      if ((k === 'say' || k === 'do') && typeof v === 'string' && v.trim()) out.push({ kind: k, text: v.trim() });
    }
  }
  return out;
}

/** The most a reply may say and try in one round (the sole-focus tier at the highest verbosity, docs/10 §5.1e). */
export const REPLY_MAX_SAY = 480;
export const REPLY_MAX_INTENT = 100;

const CharacterReplyShape = {
  say: Str.default(''),
  to: Str.optional(),
  intent: Str.default(''),
  /** What it is after in this moment, and how it comes across: for the storyteller (docs/10 §5.2). */
  want: Str.default(''),
  /** The one line that must stay word for word (a vow, a threat). */
  keep: Str.default(''),
  /** Staying out of it this round. */
  pass: z.preprocess((x) => x === true || x === 'true', z.boolean()),
  /** Words and actions in order, when the order matters (docs/10 §6, §9.1). */
  beats: listOf(BeatEntry),
  state: Str.optional(),
  /** Leaving the place: where to (docs/10 §5.1g). */
  leave: z.preprocess((x) => (x === true ? 'elsewhere' : x === false ? undefined : x), Str.optional()),
  /** Lying down to sleep. */
  sleep: z.boolean().optional(),
  vars: VarList,
  review: Review,
  remember: listOf(Remember),
  revise: listOf(Revise),
  forget: listOf(Forget),
  outcomes: Outcomes,
};
export type CharacterReply = Omit<z.infer<z.ZodObject<typeof CharacterReplyShape>>, 'beats'> & { beats: Beat[] };

/** The review as sent to providers that enforce structured outputs. */
const ReviewWire = z
  .array(z.object({ id: z.string(), verdict: z.enum(['keep', 'change', 'done', 'drop']), text: z.string().optional(), importance: z.number().optional() }))
  .optional();

/** Outcomes as sent to providers that enforce structured outputs (docs/11 §5.11). */
const OutcomesWire = z
  .array(
    z.object({
      id: z.string(),
      result: z.enum(['met', 'partly', 'missed', 'moot']),
      cause: z.enum(['them', 'me', 'circumstance']).optional(),
      why: z.string().optional(),
    }),
  )
  .optional();

/** The reply's shape as sent to providers that enforce structured outputs (parsing stays lenient). */
export const CharacterReplyWire = z.object({
  say: z.string(),
  to: z.string().optional(),
  intent: z.string(),
  want: z.string().optional(),
  keep: z.string().optional(),
  pass: z.boolean().optional(),
  beats: z.array(z.object({ say: z.string().optional(), do: z.string().optional() })).optional(),
  state: z.string().optional(),
  leave: z.string().optional(),
  sleep: z.boolean().optional(),
  review: ReviewWire,
  vars: z
    .array(
      z.object({
        key: z.string(),
        to: z.string().optional(),
        set: z.union([z.string(), z.number(), z.boolean()]).optional(),
        delta: z.number().optional(),
        add: z.string().optional(),
        remove: z.string().optional(),
        why: z.string().optional(),
      }),
    )
    .optional(),
  remember: z
    .array(
      z.object({
        kind: z.enum(['agenda', 'opinion', 'feeling', 'note', 'expectation']).optional(),
        about: z.string().optional(),
        importance: z.number().optional(),
        confidence: z.number().optional(),
        hope: z.enum(['hope', 'fear', 'neutral']).optional(),
        horizon: z.enum(['soon', 'today', 'later']).optional(),
        basis: z.string().optional(),
        text: z.string(),
        tags: z.array(z.string()),
      }),
    )
    .optional(),
  outcomes: OutcomesWire,
  revise: z.array(z.object({ id: z.string(), text: z.string().optional(), importance: z.number().optional() })).optional(),
  forget: z.array(z.string()).optional(),
});

/** Accepts anything JSON: AI replies are salvaged, never rejected wholesale. */
export const CharacterReplySchema = z.unknown().transform((raw) => parseCharacterReply(raw));

/** A character's reply as stored in its thread (raw text), parsed again (replaying a round, docs/10 §10a). */
export function readCharacterReply(raw: string): CharacterReply & { problems: string[] } {
  try {
    return parseCharacterReply(JSON.parse(extractJson(raw)));
  } catch {
    return parseCharacterReply({});
  }
}

/**
 * Parse + clamp a character's reply (state ≤ 25 words; say and intent to the widest limits here, the round holds
 * them to the character's focus tier, docs/10 §5.1e). `beats`, when given, fill an empty `say` / `intent`.
 */
export function parseCharacterReply(raw: unknown): CharacterReply & { problems: string[] } {
  const { value, problems } = parseFields(CharacterReplyShape, raw);
  const beats = beatsFromEntries(value.beats as Record<string, unknown>[]);
  let say = value.say;
  let intent = value.intent;
  if (beats.length && !say.trim()) say = beats.filter((b) => b.kind === 'say').map((b) => b.text).join(' ');
  if (beats.length && !intent.trim()) intent = beats.filter((b) => b.kind === 'do').map((b) => b.text).join('; then ');
  say = clampWords(say, REPLY_MAX_SAY).text;
  intent = clampWords(intent, REPLY_MAX_INTENT).text;
  const state = value.state ? clampWords(value.state, 25).text : undefined;
  if (value.pass) {
    // Passing: no words, no action (its state, thoughts and variables still count).
    return { ...value, beats: [], say: '', intent: '', want: '', keep: '', state, to: undefined, problems };
  }
  const want = clampWords(value.want, 25).text;
  const keep = clampWords(value.keep, 60).text;
  const to = value.to?.trim() ? (value.to.trim().startsWith('#') ? value.to.trim() : `#${value.to.trim()}`) : undefined;
  return { ...value, beats, say, intent, want, keep, state, to, problems };
}

// ---- The narrator's round block (docs/10 §9.3) ----

const RoundBlockShape = {
  briefs: z.record(z.string(), Str).default({}),
  spotlight: z.array(Str).default([]),
  state: z.record(z.string(), Str).default({}),
  vars: VarList,
  /** Every world variable's value as it stands after the round, changed or not: { "time": 10 } (docs/11 §4.10). */
  world: z.record(z.string(), z.unknown()).default({}),
  tags: z.array(Str).default([]),
  evoke: z.record(z.string(), z.array(Str)).default({}),
  notes: z.object({ remember: listOf(Remember), forget: listOf(Forget) }).default({}),
  cast: z
    .object({
      enter: listOf(
        z.object({
          name: z.string().min(1),
          appearance: Str.default(''),
          pronouns: Str.default(''),
          knownAs: Str.default(''),
          knows: z.array(Str).default([]),
          knownBy: z.array(Str).default([]),
          /** The narrator's hand-over: who they are, why here (docs/11 §2.3). */
          who: Str.default(''),
          /** What each person already in the story is to the newcomer: { "#handle": "older sibling" }. */
          ties: z.record(z.string(), Str).default({}),
        }),
      ),
      exit: z.array(Str).default([]),
    })
    .default({}),
  objects: listOf(z.object({ name: z.string().min(1), type: Str.default('item'), line: Str.default(''), gone: z.boolean().optional() })),
  scene: z
    .object({
      break: z.boolean().default(false),
      title: Str.optional(),
      location: Str.optional(),
      items: z.array(Str).optional(),
    })
    .default({}),
  /** The in-story minutes the round took. Written as "minutes" ("time" on older blocks): a story may have a variable called time. */
  minutes: z.number().min(0).max(7 * 24 * 60).optional(),
  time: z.number().min(0).max(7 * 24 * 60).optional(),
  /** The player character, created or completed by the narrator (docs/11 §2.1): fills only empty fields. */
  player: z.object({ name: Str.optional(), pronouns: Str.optional(), appearance: Str.optional(), knownAs: Str.optional() }).optional(),
  /** Names learned other than by hearing them: { "#learner": ["#whose name"] } (docs/11 §2.5). */
  names: z.record(z.string(), z.array(Str)).default({}),
  /** Ties set or changed: { "#holder": { "#other": "what other is to holder", "#x": "" removes } } (docs/11 §2.6). */
  ties: z.record(z.string(), z.record(z.string(), Str)).default({}),
  /** Who falls asleep, passes out or wakes: { "#handle": "asleep" | "unconscious" | "awake" } (docs/10 §5.1f). */
  awareness: z.record(z.string(), Str).default({}),
  /** The roll call (docs/10 §5.1g): where everyone here or nearby is as the round ends, and how they are. */
  roll: z.unknown().transform(parseRoll),
  /** The dialogue as it stands in the prose, the player's words aside (docs/10 §5.2); undefined when not given. */
  said: z.unknown().transform(parseSaid),
};
export type RoundBlock = z.infer<z.ZodObject<typeof RoundBlockShape>>;

export function parseRoundBlock(raw: unknown): { block: RoundBlock; problems: string[] } {
  const { value, problems } = parseFields(RoundBlockShape, raw);
  const minutes = value.minutes ?? value.time;
  return { block: { ...value, minutes, time: minutes }, problems };
}

/** An empty block (nothing changes). */
export const emptyBlock = (): RoundBlock => parseRoundBlock({}).block;

/** For the distributor: the same block, any JSON accepted and salvaged. */
export const RoundBlockSchema = z.unknown().transform((raw) => parseRoundBlock(raw).block);

/**
 * Split the narrator's reply into the prose the player reads and the raw round
 * block. The prose is everything before the first ``` fence (exactly what the
 * streaming gate showed). The block is the ```round fence, or a fenced/trailing
 * JSON object with "briefs"; an unclosed fence (cut-off reply) is still tried.
 */
export function splitNarratorReply(text: string): { prose: string; rawBlock?: string } {
  const prose = text.split('```')[0].trim();
  const fenced = text.match(/```\s*(?:round|json)?\s*\n?([\s\S]*?)(?:```|$)/i);
  if (fenced && fenced[1].includes('{')) return { prose, rawBlock: fenced[1].trim() };
  const trailing = text.lastIndexOf('{"briefs"');
  if (trailing >= 0) return { prose: text.slice(0, trailing).trim(), rawBlock: text.slice(trailing) };
  return { prose };
}

/** Parse a raw block string; undefined when it is not JSON at all. */
export function readRoundBlock(rawBlock: string | undefined): { block: RoundBlock; problems: string[] } | undefined {
  if (!rawBlock) return undefined;
  try {
    return parseRoundBlock(JSON.parse(extractJson(rawBlock)));
  } catch {
    return undefined;
  }
}

// ---- Variable entries → pipeline ops ----

const OP_ORDER: VarOpKind[] = ['set', 'delta', 'add', 'remove', 'toggle'];

/** One reply entry ({key, set|delta|add|remove|toggle, why}) as a pipeline op for `holder`. */
export function entryToOp(entry: VarEntry, holder: string): VarOp | undefined {
  for (const op of OP_ORDER) {
    if (op === 'toggle' ? entry.toggle !== undefined : (entry as Record<string, unknown>)[op] !== undefined) {
      return { holder, key: entry.key, op, value: op === 'toggle' ? undefined : (entry as Record<string, unknown>)[op], why: entry.why };
    }
  }
  return undefined;
}

// ---- Dialogue mode (docs/10 §7, §9.2) ----

const DialogueReplyShape = {
  say: Str.default(''),
  gesture: Str.default(''),
  state: Str.optional(),
  review: Review,
  remember: listOf(Remember),
  revise: listOf(Revise),
  forget: listOf(Forget),
  outcomes: Outcomes,
  act: Str.optional(),
};
export type DialogueReply = z.infer<z.ZodObject<typeof DialogueReplyShape>>;

/** Parse + clamp a conversation reply (say ≤ 80 words, gesture ≤ 15, state and act ≤ 25). */
export function parseDialogueReply(raw: unknown): DialogueReply & { problems: string[] } {
  const { value, problems } = parseFields(DialogueReplyShape, raw);
  const act = value.act?.trim() ? clampWords(value.act, 25).text : undefined;
  return {
    ...value,
    say: clampWords(value.say, REPLY_MAX_SAY).text,
    gesture: clampWords(value.gesture, 15).text,
    state: value.state?.trim() ? clampWords(value.state, 25).text : undefined,
    act,
    problems,
  };
}
export const DialogueReplySchema = z.unknown().transform((raw) => parseDialogueReply(raw));

export const DialogueReplyWire = z.object({
  say: z.string(),
  gesture: z.string().optional(),
  state: z.string().optional(),
  review: ReviewWire,
  remember: z
    .array(z.object({ kind: z.enum(['agenda', 'opinion', 'feeling', 'note', 'expectation']).optional(), about: z.string().optional(), importance: z.number().optional(), confidence: z.number().optional(), hope: z.enum(['hope', 'fear', 'neutral']).optional(), horizon: z.enum(['soon', 'today', 'later']).optional(), basis: z.string().optional(), text: z.string(), tags: z.array(z.string()) }))
    .optional(),
  outcomes: OutcomesWire,
  revise: z.array(z.object({ id: z.string(), text: z.string().optional(), importance: z.number().optional() })).optional(),
  forget: z.array(z.string()).optional(),
  act: z.string().optional(),
});

// ---- The director: who the player's words are meant for (docs/10 §5.1b) ----

export interface Direction {
  /** #handles (resolved to object ids by the round) the player's words are meant for. */
  to: string[];
  /** The player addressed everyone present. */
  all: boolean;
  /** People not spoken to who would plausibly react anyway. */
  react: string[];
  why: string;
}

export const DirectionReply = z.unknown().transform((raw): Direction => {
  const r = (stripNulls(raw) && typeof raw === 'object' ? (stripNulls(raw) as Record<string, unknown>) : {}) as Record<string, unknown>;
  const handles = (x: unknown) => (Array.isArray(x) ? x : typeof x === 'string' && x.trim() ? [x] : []).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim());
  return { to: handles(r.to), all: r.all === true, react: handles(r.react), why: typeof r.why === 'string' ? r.why.slice(0, 200) : '' };
});
