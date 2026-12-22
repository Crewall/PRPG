import { z } from 'zod';
import { clampWords, normalizeTag } from './text.ts';
import { estimateTokens } from '../util/tokens.ts';
import { formatGameClock } from '../util/gameClock.ts';

// Self-written thoughts (docs/11 §5): preparing writes, fading and choosing
// recalls. Pure — the thought store does the I/O.

export const MAX_TAGS = 6;
export const MAX_THOUGHT_WORDS = 40;
export const MAX_REMEMBER_PER_REPLY = 5;
export const MAX_REVISE_PER_REPLY = 10;
export const MAX_FORGET_PER_REPLY = 10;
/** How many related thoughts already in the thread are shown again for review each round (docs/11 §5.12). */
export const MAX_REVIEW = 8;
/** Active agenda items per character (docs/11 §5.6). */
export const MAX_AGENDA = 4;
/** From this importance a thought never fades (docs/11 §5.7). */
export const NEVER_FADES = 8;
/** From this importance a thought is always on its owner's mind, like a pinned one. */
export const ALWAYS_ON = 9;
/** Opinions and feelings from this current importance are shown to the narrator (docs/11 §5.9). */
export const NARRATOR_SEES = 7;
/** Self-written opinions and feelings about someone stop here; above it, +1 per scene (docs/11 §5.7b). */
export const OPINION_CAP = 7;
/** A revision raises importance by at most this much (docs/11 §5.7b). */
export const MAX_RAISE = 2;
/**
 * Expectations (docs/11 §5.11): the defaults of the story settings that tune them (`minds.expectation*`). Rounds are
 * counted in the rounds the owner took part in.
 */
export const EXPECTATION_DEFAULTS = {
  /** Open expectations per character. */
  max: 6,
  /** Shown to their owner each round from this confidence (1 = all). */
  shownFrom: 1,
  /** Rounds after which an unresolved expectation expires, by horizon. */
  soonRounds: 3,
  todayRounds: 15,
  /** A miss held at this confidence or more is a surprise (and a hit held at 10 − this or less). */
  surpriseAt: 7,
  /** What a hit adds to the thought it comes from, and a miss takes away. */
  metRaise: 1,
  missDrop: 2,
} as const;
export type ExpectationSettings = { -readonly [K in keyof typeof EXPECTATION_DEFAULTS]: number };

export const THOUGHT_KINDS = ['agenda', 'opinion', 'feeling', 'note', 'expectation'] as const;
export const HOPES = ['hope', 'fear', 'neutral'] as const;
export type Hope = (typeof HOPES)[number];
export const HORIZONS = ['soon', 'today', 'later'] as const;
export type Horizon = (typeof HORIZONS)[number];
/** How an expectation turned out (docs/11 §5.11). `open`: nothing about it yet (no change). */
export const OUTCOME_RESULTS = ['met', 'partly', 'missed', 'moot', 'open'] as const;
export type OutcomeResult = (typeof OUTCOME_RESULTS)[number];
/** Who made it turn out this way: the person it was about, the owner, or circumstance (a reason they couldn't help). */
export const OUTCOME_CAUSES = ['them', 'me', 'circumstance'] as const;
export type OutcomeCause = (typeof OUTCOME_CAUSES)[number];
export interface ExpectationOutcome {
  /** The expectation's short id as written ("t9"). */
  id: string;
  result: OutcomeResult;
  /** Undefined = unclear. */
  cause?: OutcomeCause;
  why?: string;
}
export const ThoughtKind = z.enum(THOUGHT_KINDS);
export type ThoughtKind = z.infer<typeof ThoughtKind>;

/** "7", 7.4, "high" (ignored) → an importance 1–10, or the default. */
export function clampImportance(x: unknown, fallback = 5): number {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
  return Number.isFinite(n) ? Math.min(10, Math.max(1, Math.round(n))) : fallback;
}

/** A kind as a model may write it ("Goal", "plan", "opinions") → one of the four, else 'note'. */
export function normalizeKind(x: unknown): ThoughtKind {
  const k = String(x ?? '').trim().toLowerCase();
  if (/^(agenda|goal|goals|plan|plans|aim|intent)$/.test(k)) return 'agenda';
  if (/^(opinion|opinions|impression|view|judgement|judgment)$/.test(k)) return 'opinion';
  if (/^(feeling|feelings|emotion)$/.test(k)) return 'feeling';
  if (/^(expectation|expectations|expect|prediction|guess|hope|fear|foresee)$/.test(k)) return 'expectation';
  return 'note';
}

/** A result as a model may write it ("came true", "yes", "half", "wrong", "no longer") → one of the five, or undefined. */
export function normalizeResult(x: unknown): OutcomeResult | undefined {
  if (x === true) return 'met';
  if (x === false) return 'missed';
  const k = String(x ?? '').trim().toLowerCase().replace(/[’']/g, "'").replace(/[.!]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!k) return undefined;
  if (/^(open|pending|not yet|nothing( yet)?|unknown|unclear|undecided|neutral|still open|no news|wait(ing)?|none|n\/a|unchanged)$/.test(k)) return 'open';
  if (/^(moot|void|irrelevant|obsolete|cancell?ed|dropped|no longer( relevant| applies| matters)?|doesn't apply|does not apply|not relevant|n\/a any more|gone|withdrawn)$/.test(k)) return 'moot';
  if (/^(part(ly|ial|ially)?( met| true| fulfilled)?|half( met| true)?|some(what|( of it))|mixed|in part|kind of|sort of|almost|mostly)$/.test(k)) return 'partly';
  if (/^(missed|miss|false|no|wrong|failed|fail|unmet|not met|broken|didn't happen|did not happen|didn't come true|did not come true|not true|disproved|disproven|refuted|mistaken|incorrect|off)$/.test(k)) return 'missed';
  if (/^(met|meet|hit|true|yes|right|correct|confirmed|fulfilled|happened|came true|it happened|as expected|proven|proved|done|kept|true indeed)$/.test(k)) return 'met';
  return undefined;
}

/** A cause as a model may write it → one of the three, or undefined (unclear). */
export function normalizeCause(x: unknown): OutcomeCause | undefined {
  const k = String(x ?? '').trim().toLowerCase().replace(/[’']/g, "'").replace(/[.!]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!k || /^(unclear|unknown|\?|not sure|unsure)$/.test(k)) return undefined;
  if (/^(me|myself|i|self|mine|my (fault|doing|choice|mistake)|on me|i did)$/.test(k)) return 'me';
  if (/^(circumstances?|chance|luck|bad luck|good luck|fate|nobody|no one|none|noone|accident|not (their|his|her) fault|no fault|someone else|others?|excused|valid reason|(they|he|she) couldn't help it|weather|world|outside|external)$/.test(k)) return 'circumstance';
  if (/^(them|they|him|her|their (fault|doing|choice)|his (fault|doing|choice)|her (fault|doing|choice)|other|the other|blame|fault|their own choice|on (them|him|her)|deliberate|on purpose)$/.test(k) || /^#/.test(k)) return 'them';
  return undefined;
}

/**
 * The outcomes of a reply (docs/11 §5.11), as a model may write them: a list of
 * `{ id, result, cause, why }` (also `outcome`, `status`, `fault`, `reason`), a map `{ "t9": "met" }` or
 * `{ "t9": { result, cause } }`. Entries that can't be read come back in `unread`.
 */
export function parseOutcomes(raw: unknown): { outcomes: ExpectationOutcome[]; unread: string[] } {
  const outcomes: ExpectationOutcome[] = [];
  const unread: string[] = [];
  const add = (id: unknown, v: unknown) => {
    const idText = String(id ?? '').trim();
    let resultRaw: unknown = v;
    let causeRaw: unknown;
    let why: unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      resultRaw = o.result ?? o.outcome ?? o.status ?? o.met ?? o.value;
      causeRaw = o.cause ?? o.fault ?? o.blame ?? o.who ?? o.by;
      why = o.why ?? o.reason ?? o.because ?? o.note;
    }
    const result = normalizeResult(resultRaw);
    if (parseThoughtHandle(idText) === undefined || !result) {
      unread.push(`${idText || '(no id)'}: ${typeof resultRaw === 'string' ? `"${resultRaw}"` : JSON.stringify(resultRaw ?? null)}`);
      return;
    }
    const cause = normalizeCause(causeRaw);
    outcomes.push({ id: idText, result, ...(cause ? { cause } : {}), ...(typeof why === 'string' && why.trim() ? { why: clampWords(why.trim(), 25).text } : {}) });
  };
  if (Array.isArray(raw)) {
    for (const e of raw) {
      if (e && typeof e === 'object' && !Array.isArray(e)) {
        const o = e as Record<string, unknown>;
        add(o.id ?? o.expectation ?? o.thought ?? o.t, o);
      } else if (typeof e === 'string' && /^\s*t?\d+\s*[:=]/i.test(e)) {
        const [id, ...rest] = e.split(/[:=]/);
        add(id, rest.join(':'));
      } else unread.push(JSON.stringify(e));
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) add(k, v);
  }
  return { outcomes, unread };
}

/** "fear", "dread" → 'fear'; "want", "wish" → 'hope'; anything else 'neutral'. */
export function normalizeHope(x: unknown): Hope {
  const k = String(x ?? '').trim().toLowerCase();
  if (/^(hope|hopes|want|wish|desire)$/.test(k)) return 'hope';
  if (/^(fear|fears|dread|worry|afraid)$/.test(k)) return 'fear';
  return 'neutral';
}

export function normalizeHorizon(x: unknown): Horizon {
  const k = String(x ?? '').trim().toLowerCase();
  if (/^(soon|next|now|immediately)/.test(k)) return 'soon';
  if (/^(today|tonight|this)/.test(k)) return 'today';
  return k ? 'later' : 'soon';
}

export const RememberOp = z.object({
  text: z.string(),
  tags: z.array(z.string()).default([]),
  pin: z.boolean().default(false),
  kind: z.unknown().optional(),
  about: z.string().optional(),
  importance: z.unknown().optional(),
  /** Expectations (docs/11 §5.11). */
  confidence: z.unknown().optional(),
  hope: z.unknown().optional(),
  horizon: z.unknown().optional(),
  /** The thought it comes from ("t4"). */
  basis: z.unknown().optional(),
});
/** As written by a model, the seeder or the API: only the text is required. */
export type RememberOp = z.input<typeof RememberOp>;

export const ReviseOp = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  text: z.string().optional(),
  importance: z.unknown().optional(),
  kind: z.unknown().optional(),
  tags: z.array(z.string()).optional(),
});
export type ReviseOp = z.infer<typeof ReviseOp>;

// ---- The review (docs/11 §5.12) ----

export const VERDICTS = ['keep', 'change', 'done', 'drop'] as const;
export type Verdict = (typeof VERDICTS)[number];
export interface ReviewEntry {
  id: string;
  verdict: Verdict;
  text?: string;
  importance?: unknown;
}

/** A verdict as a model may write it ("reworded", "achieved", "obsolete"); undefined when it means none of them. */
export function normalizeVerdict(raw: unknown): Verdict | undefined {
  const s = String(raw ?? '').trim().toLowerCase();
  if (/^(keep|kept|same|unchanged|still|stays?|ok|hold|holds)\b/.test(s)) return 'keep';
  if (/^(chang|reword|revis|updat|rais|lower|edit|adjust|more|less)/.test(s)) return 'change';
  if (/^(done|achiev|complet|finish|fulfil|accomplish|settled|resolved)/.test(s)) return 'done';
  if (/^(drop|forg[eo]t|remov|obsolete|delet|abandon|wrong|irrelevant|let go|discard)/.test(s)) return 'drop';
  return undefined;
}

/**
 * A reply's `review`: a list of { id, verdict, text?, importance? }, or a map { "t3": "keep", "t5": { … } }.
 * Entries that name no thought or no readable verdict are left out (an unmarked thought is kept).
 */
export function parseReview(raw: unknown): ReviewEntry[] {
  const entries: Record<string, unknown>[] = Array.isArray(raw)
    ? raw.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    : raw && typeof raw === 'object'
      ? Object.entries(raw).map(([id, v]) => (v && typeof v === 'object' ? { id, ...(v as Record<string, unknown>) } : { id, verdict: v }))
      : [];
  const out: ReviewEntry[] = [];
  const seen = new Set<number>();
  for (const e of entries) {
    const seq = parseThoughtHandle(e.id);
    if (seq === undefined || seen.has(seq)) continue;
    const text = typeof e.text === 'string' && e.text.trim() ? e.text : undefined;
    const changes = text !== undefined || (e.importance !== undefined && e.importance !== null);
    const verdict = normalizeVerdict(e.verdict) ?? (changes ? 'change' : undefined);
    if (!verdict) continue;
    seen.add(seq);
    out.push({ id: `t${seq}`, verdict, ...(text !== undefined ? { text } : {}), ...(e.importance != null ? { importance: e.importance } : {}) });
  }
  return out;
}

export type ThoughtStatus = 'active' | 'revoked' | 'revised' | 'faded' | 'done' | 'displaced' | 'met' | 'partly' | 'missed' | 'moot' | 'expired';

export interface Thought {
  id: string;
  storyId: string;
  owner: string;
  seq: number;
  text: string;
  tags: string[];
  pinned: boolean;
  status: ThoughtStatus;
  source: 'self' | 'seed' | 'compactor' | 'user';
  kind: ThoughtKind;
  /** 1–10 as written; the current importance fades (docs/11 §5.7). */
  importance: number;
  /** The object id it is about (opinions, feelings), or null. */
  about: string | null;
  createdTurnId: string | null;
  /** In-story time it was written (game-clock minutes); null for older thoughts. */
  createdClockMin: number | null;
  /** In-story time it was written, revised or last came up. */
  renewedClockMin: number | null;
  /** The thought this one replaced. */
  revises: string | null;
  /** The round it was written, revised or last came up (fading by rounds, docs/11 §5.7). */
  renewedTurnIndex: number | null;
  /** Expectations (docs/11 §5.11): how sure 1–10, hope/fear/neutral, horizon, the thought it comes from. */
  confidence: number | null;
  hope: Hope | null;
  horizon: Horizon | null;
  basis: string | null;
  /** Expectations: the rounds its owner took part in while it was open (the horizon counts these, docs/11 §5.11). */
  openRounds: number;
  /** When it was last changed by hand (advanced mode), or null (docs/11 §5.10c). */
  userEditedAt: number | null;
  /** Its wording before the last hand edit of the text. */
  formerText: string | null;
  revokedTurnId: string | null;
  lastRecalledTurnId: string | null;
  recallCount: number;
  createdAt: number;
}

/** The short id a model sees: t12. */
export const thoughtHandle = (t: Pick<Thought, 'seq'>) => `t${t.seq}`;

/** Parse "t12" / "12" / 12 → 12. */
export function parseThoughtHandle(h: unknown): number | undefined {
  const m = String(h).trim().match(/^t?(\d+)$/i);
  return m ? Number(m[1]) : undefined;
}

// ---- Importance and fading (docs/11 §5.7) ----

/** Does this thought fade at all? Agenda items, pinned thoughts and importance 8–10 don't. */
export function fades(t: Pick<Thought, 'kind' | 'pinned' | 'importance' | 'owner'>): boolean {
  return t.kind !== 'agenda' && !t.pinned && t.importance < NEVER_FADES && t.owner !== 'narrator';
}

/** Where the story is now, and how fast thoughts fade (docs/11 §5.7). */
export interface FadeClock {
  clockMin: number | null | undefined;
  turnIndex: number | null | undefined;
  fadeHours: number;
  fadeRounds: number;
}

type Fadable = Pick<Thought, 'kind' | 'pinned' | 'importance' | 'owner' | 'renewedClockMin' | 'createdClockMin'> & Partial<Pick<Thought, 'renewedTurnIndex'>>;

/**
 * Importance now: the larger loss of one point per `fadeHours` in-story hours and one point per `fadeRounds` rounds
 * since it was renewed (a long conversation barely moves the clock, docs/11 §5.7).
 */
export function currentImportance(t: Fadable, now: FadeClock): number {
  if (!fades(t)) return t.importance;
  const since = t.renewedClockMin ?? t.createdClockMin;
  const byHours = now.clockMin != null && since != null && now.fadeHours > 0 ? Math.floor(Math.max(0, now.clockMin - since) / (now.fadeHours * 60)) : 0;
  const byRounds = now.turnIndex != null && t.renewedTurnIndex != null && now.fadeRounds > 0 ? Math.floor(Math.max(0, now.turnIndex - t.renewedTurnIndex) / now.fadeRounds) : 0;
  return Math.max(0, t.importance - Math.max(byHours, byRounds));
}

/** Always on its owner's mind (shown once per thread window, like pinned, docs/11 §5.9). Expectations have their own list. */
export const alwaysOn = (t: Pick<Thought, 'kind' | 'pinned' | 'importance'>) => t.kind !== 'expectation' && (t.pinned || t.kind === 'agenda' || t.importance >= ALWAYS_ON);

// ---- Writing ----

export interface PreparedThought {
  text: string;
  tags: string[];
  pinned: boolean;
  kind: ThoughtKind;
  importance: number;
  /** Expectations only. */
  confidence?: number;
  hope?: Hope;
  horizon?: Horizon;
  /** The basis thought's short id ("t4" → 4). */
  basisSeq?: number;
  /** The #handle (without '#') it is about, checked against the roster. */
  aboutHandle?: string;
  notes: string[];
}

/**
 * Normalize a remember op: text ≤ 40 words, kind and importance clamped, tags normalized and capped, `#x` tags and
 * `about` checked against the roster (unknown → plain tag / dropped), the `about` person added as a tag, untagged
 * notes pinned. Returns undefined when nothing usable is left.
 */
export function prepareRemember(op: RememberOp, rosterHandles: Set<string>): PreparedThought | undefined {
  const notes: string[] = [];
  const clamped = clampWords(op.text.replace(/\s+/g, ' '), MAX_THOUGHT_WORDS);
  if (!clamped.text) return undefined;
  if (clamped.clamped) notes.push(`shortened to ${MAX_THOUGHT_WORDS} words`);
  let kind = normalizeKind(op.kind);
  const importance = clampImportance(op.importance);
  let aboutHandle: string | undefined;
  if (op.about?.trim()) {
    const a = normalizeTag(op.about.trim().startsWith('#') ? op.about.trim() : `#${op.about.trim()}`).slice(1);
    if (a && rosterHandles.has(a)) aboutHandle = a;
    else notes.push(`no one/nothing is called #${a || op.about.trim()}; kept without "about"`);
  }
  if (kind === 'opinion' && !aboutHandle) kind = 'note';
  const tags: string[] = [];
  const addTag = (tag: string) => {
    if (tag && !tags.includes(tag)) tags.push(tag);
  };
  if (aboutHandle) addTag(`#${aboutHandle}`);
  for (const raw of op.tags ?? []) {
    let tag = normalizeTag(raw);
    if (!tag) continue;
    if (tag.startsWith('#') && !rosterHandles.has(tag.slice(1))) {
      notes.push(`no one/nothing is called ${tag}; kept as the tag '${tag.slice(1)}'`);
      tag = tag.slice(1);
    }
    addTag(tag);
  }
  if (tags.length > MAX_TAGS) {
    notes.push(`only the first ${MAX_TAGS} tags were kept`);
    tags.length = MAX_TAGS;
  }
  const expectation =
    kind === 'expectation'
      ? { confidence: clampImportance(op.confidence, 5), hope: normalizeHope(op.hope), horizon: normalizeHorizon(op.horizon), ...(parseThoughtHandle(op.basis ?? '') !== undefined ? { basisSeq: parseThoughtHandle(op.basis) } : {}) }
      : {};
  return { text: clamped.text, tags, pinned: !!op.pin || (tags.length === 0 && kind === 'note'), kind, importance, ...(aboutHandle ? { aboutHandle } : {}), ...expectation, notes };
}

// ---- Reading ----

export interface RenderOpts {
  /** The handle (without '#') of who/what it is about. */
  aboutHandle?: string | null;
  /** The current importance, when it differs from the written one. */
  current?: number;
}

/**
 * "t12 · Day 2, 19:40 · opinion of #agnes, 7/10 [caseworker] She says what the file says." (docs/11 §5.9)
 * Agenda: "t3 · agenda, 7/10 [kettle] Get the kettle." A note: "t9 · Day 1, 08:10 · 5/10 [kettle] …".
 */
export function renderThought(t: Pick<Thought, 'seq' | 'tags' | 'text'> & Partial<Pick<Thought, 'kind' | 'importance' | 'createdClockMin' | 'confidence' | 'hope' | 'horizon'>>, opts: RenderOpts = {}): string {
  const when = t.createdClockMin != null ? ` · ${formatGameClock(t.createdClockMin)}` : '';
  const kind = t.kind ?? 'note';
  const imp = opts.current ?? t.importance;
  const about = opts.aboutHandle ? `#${opts.aboutHandle}` : '';
  let label = '';
  if (kind === 'agenda') label = ` · agenda${imp !== undefined ? `, ${imp}/10` : ''}`;
  else if (kind === 'expectation') {
    const x = t as Partial<Pick<Thought, 'confidence' | 'hope' | 'horizon'>>;
    const feel = x.hope && x.hope !== 'neutral' ? `${x.hope}, ` : '';
    label = ` · expectation${about ? ` about ${about}` : ''} · ${feel}${x.confidence ?? 5}/10 sure, matters ${imp ?? 5}${x.horizon ? `, ${x.horizon}` : ''}`;
  } else if (imp !== undefined) {
    const head = kind === 'opinion' ? `opinion${about ? ` of ${about}` : ''}` : kind === 'feeling' ? `feeling${about ? ` about ${about}` : ''}` : '';
    label = ` · ${head ? `${head}, ` : ''}${imp}/10`;
  }
  const tags = t.tags.filter((g) => !about || g !== about);
  return `${thoughtHandle(t)}${when}${label}${tags.length ? ` [${tags.join(', ')}]` : ''} ${t.text}`;
}

export interface RecallOpts {
  /** Current importance of a thought (fading applied). */
  current?: (t: Thought) => number;
  /** Object ids present this round: a thought about one of them is more relevant. */
  present?: Set<string>;
}

/**
 * Which thoughts come back this round (docs/11 §5.4, §5.9): active, not always on, sharing at least one tag with the
 * active set (or about someone present), not shown since the last compaction. Score = 2 × matching tags + 2 if about
 * someone present + current importance ÷ 2 + recency; take the best within budget.
 */
export function selectRecall(thoughts: Thought[], activeTags: Set<string>, alreadyShown: Set<string>, budgetTokens: number, opts: RecallOpts = {}): Thought[] {
  const current = opts.current ?? ((t: Thought) => t.importance);
  const aboutPresent = (t: Thought) => !!t.about && !!opts.present?.has(t.about);
  const candidates = thoughts.filter(
    (t) => t.status === 'active' && t.kind !== 'expectation' && !alwaysOn(t) && !alreadyShown.has(t.id) && current(t) > 0 && (t.tags.some((g) => activeTags.has(g)) || aboutPresent(t)),
  );
  if (!candidates.length) return [];
  const maxSeq = Math.max(...candidates.map((t) => t.seq));
  const scored = candidates
    .map((t) => ({ t, score: 2 * t.tags.filter((g) => activeTags.has(g)).length + (aboutPresent(t) ? 2 : 0) + current(t) / 2 + t.seq / (maxSeq + 1) }))
    .sort((a, b) => b.score - a.score || b.t.seq - a.t.seq);
  const out: Thought[] = [];
  let used = 0;
  for (const { t } of scored) {
    const cost = estimateTokens(renderThought(t)) + 2;
    if (used + cost > budgetTokens) continue;
    used += cost;
    out.push(t);
  }
  return out;
}

/**
 * Tags of the owner that appear in a text as a word or phrase (docs/11 §5.4,
 * last bullet): "the ledger is gone" evokes 'ledger'; 'old-mill' matches "old mill".
 */
export function tagsMentioned(text: string, vocabulary: Iterable<string>): string[] {
  const hay = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ' ')} `;
  const out: string[] = [];
  for (const tag of vocabulary) {
    const needle = tag.replace(/^#/, '').replace(/[-_]+/g, ' ');
    if (needle && hay.includes(` ${needle} `)) out.push(tag);
  }
  return out;
}
