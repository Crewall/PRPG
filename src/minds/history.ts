import type { Db, Row } from '../db/db.ts';
import type { StoryStore } from '../db/stores/storyStore.ts';
import type { Turn } from '../domain.ts';
import { formatGameClock } from '../util/gameClock.ts';
import { holdersFor, valueOf } from './service.ts';
import type { MindsDeps } from './service.ts';
import { knowsName } from './names.ts';
import { STATE_KEY, appliesTo, canSee, relationParts, renderValue } from './variables.ts';
import type { HolderInfo, VariableDef, VariableValue, Viewer } from './variables.ts';
import type { Awareness, Place } from './presence.ts';

// The record of every round (docs/10 §10d): each variable's value, and where and how everyone was, as the round
// ended. For looking back (a table now, graphs later); no AI ever sees it. Kept in the turn's meta, so it goes and
// comes back with the turn. Rounds from before it existed are rebuilt from the change log as far as that goes.

export interface RoundRecord {
  clockMin: number;
  location?: string;
  /** holder ("world", a character, a pair) → variable key → value. A variable that didn't exist yet isn't there. */
  values: Record<string, Record<string, VariableValue>>;
  who: Record<string, { place: Place; where?: string; awareness: Awareness; state?: string }>;
}

export interface HistoryDeps extends MindsDeps {
  stories: StoryStore;
}

/** Everything as it stands now. */
export function takeRecord(deps: HistoryDeps, storyId: string): RoundRecord {
  const story = deps.stories.getStory(storyId)!;
  const scene = story.currentSceneId ? deps.stories.getScene(story.currentSceneId) : undefined;
  const defs = deps.variables.listDefs(storyId);
  const values: RoundRecord['values'] = {};
  for (const [hid, holder] of holdersFor(deps, storyId)) {
    for (const d of defs) if (appliesTo(d, holder)) (values[hid] ??= {})[d.key] = valueOf(deps, storyId, d, hid);
  }
  const here = new Set(scene?.activeNpcIds ?? []);
  const who: RoundRecord['who'] = {};
  for (const s of deps.sheets.listForStory(storyId)) {
    const place: Place = s.isPlayer || here.has(s.objectId) ? 'here' : s.nearby ? 'nearby' : 'away';
    who[s.objectId] = { place, awareness: s.awareness, ...(s.whereabouts ? { where: s.whereabouts } : {}), ...(s.state ? { state: s.state } : {}) };
  }
  const location = scene?.locationObjectId ? deps.memory.getObject(scene.locationObjectId)?.name : undefined;
  return { clockMin: story.clockMin, ...(location ? { location } : {}), values, who };
}

export interface HistoryColumn {
  key: string;
  label: string;
}
export interface HistoryGroup {
  /** "world", a character id or a pair. */
  id: string;
  label: string;
  columns: HistoryColumn[];
}
export interface HistoryRound {
  turnId: string;
  index: number;
  clockMin: number | null;
  time: string | null;
  location: string | null;
  /** Rebuilt from the change log: a round from before the record existed. */
  rebuilt?: boolean;
  /** Group id → column key → how it reads (null: not there yet), and the raw value for numbers. */
  cells: Record<string, Record<string, { text: string; value?: number } | null>>;
}

const PLACE = '$place';
const AWARENESS = '$awareness';

/** The whole story, round by round, as `viewer` may see it. */
export function historyTable(deps: HistoryDeps, db: Db, storyId: string, viewer: Viewer): { groups: HistoryGroup[]; rounds: HistoryRound[] } {
  const all = viewer.kind === 'advanced' || viewer.kind === 'narrator';
  const defs = deps.variables.listDefs(storyId);
  const holders = holdersFor(deps, storyId);
  const playerId = viewer.kind === 'player' ? viewer.playerId : null;
  const name = (oid: string) => {
    const obj = deps.memory.getObject(oid);
    if (all || oid === playerId || knowsName(deps, storyId, playerId, oid)) return obj?.name ?? '?';
    return deps.sheets.get(oid)?.knownAs || 'someone';
  };
  const visible = (d: VariableDef, h: HolderInfo) => appliesTo(d, h) && canSee(d, h.id, viewer);
  const groups: HistoryGroup[] = [];
  for (const [hid, holder] of holders) {
    const pair = relationParts(hid);
    const sheet = pair || hid === 'world' ? undefined : deps.sheets.get(hid);
    const own = all || hid === playerId;
    const columns: HistoryColumn[] = [
      ...(sheet && !sheet.isPlayer && all ? [{ key: PLACE, label: 'Where' }, { key: AWARENESS, label: 'Awake' }] : []),
      ...defs.filter((d) => visible(d, holder)).map((d) => ({ key: d.key, label: d.label })),
      ...(sheet && own ? [{ key: STATE_KEY, label: 'State' }] : []),
    ];
    if (columns.length) groups.push({ id: hid, label: hid === 'world' ? 'The world' : pair ? `${name(pair.from)} → ${name(pair.to)}` : name(hid), columns });
  }

  const turns = deps.stories.listTurns(storyId, { fromIndex: 0, limit: 100_000 }).filter((t) => t.status === 'complete');
  const older = turns.filter((t) => !t.meta.record);
  const rebuilt = older.length ? rebuild(deps, db, storyId, turns, defs) : new Map<string, RoundRecord>();
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const rounds = turns.map((t): HistoryRound => {
    const rec = (t.meta.record as RoundRecord | undefined) ?? rebuilt.get(t.id);
    const cells: HistoryRound['cells'] = {};
    for (const g of groups) {
      const row: Record<string, { text: string; value?: number } | null> = (cells[g.id] = {});
      for (const c of g.columns) {
        const who = rec?.who[g.id];
        if (c.key === PLACE) row[c.key] = who ? { text: who.where && who.place !== 'here' ? `${who.place} (${who.where})` : who.place } : null;
        else if (c.key === AWARENESS) row[c.key] = who ? { text: who.awareness } : null;
        else if (c.key === STATE_KEY) row[c.key] = who ? { text: who.state ?? '—' } : null;
        else {
          const v = rec?.values[g.id]?.[c.key];
          row[c.key] = v === undefined ? null : { text: typeof v === 'string' ? v || '—' : renderValue(byKey.get(c.key)!, v), ...(typeof v === 'number' ? { value: v } : {}) };
        }
      }
    }
    const clockMin = rec?.clockMin ?? (typeof t.meta.clockMin === 'number' ? t.meta.clockMin : null);
    return { turnId: t.id, index: t.index, clockMin, time: clockMin === null ? null : formatGameClock(clockMin), location: rec?.location ?? null, ...(t.meta.record ? {} : { rebuilt: true }), cells };
  });
  return { groups, rounds };
}

/** Rounds without a record, from the change log: values as they changed; who was there, from what the round noted. */
function rebuild(deps: HistoryDeps, db: Db, storyId: string, turns: Turn[], defs: VariableDef[]): Map<string, RoundRecord> {
  const indexOf = new Map(turns.map((t) => [t.id, t.index]));
  const changes = db
    .prepare(`SELECT turn_id, holder, def_key, old_json, new_json, created_at FROM variable_changes WHERE story_id = ? AND result IN ('applied', 'clamped') ORDER BY rowid`)
    .all<Row>(storyId)
    .map((r) => ({
      // A change outside a round (by hand, by the seeder) counts from the first round that ended after it.
      at: indexOf.get(r.turn_id as string) ?? turns.find((t) => t.updatedAt >= Number(r.created_at))?.index ?? Infinity,
      holder: r.holder as string,
      key: r.def_key as string,
      old: r.old_json === null ? undefined : (JSON.parse(r.old_json as string) as VariableValue),
      new: r.new_json === null ? undefined : (JSON.parse(r.new_json as string) as VariableValue),
    }));
  // Before its first change a value was whatever that change found there; one that never changed is what it is now.
  const now = takeRecord(deps, storyId);
  const values = new Map<string, VariableValue | undefined>();
  const id = (holder: string, key: string) => `${holder}\n${key}`;
  for (const [holder, vs] of Object.entries(now.values)) for (const [key, v] of Object.entries(vs)) values.set(id(holder, key), v);
  const first = new Set<string>();
  for (const c of changes) {
    const k = id(c.holder, c.key);
    if (!first.has(k)) values.set(k, c.old);
    first.add(k);
  }
  const born = new Map(deps.sheets.listForStory(storyId).map((s) => [s.objectId, s.createdAt]));
  const known = new Set(defs.map((d) => d.key));
  const out = new Map<string, RoundRecord>();
  let next = 0;
  for (const t of turns) {
    for (; next < changes.length && changes[next].at <= t.index; next++) values.set(id(changes[next].holder, changes[next].key), changes[next].new);
    if (t.meta.record) continue;
    const there = (oid: string) => (born.get(oid) ?? 0) <= t.updatedAt;
    const rec: RoundRecord = { clockMin: typeof t.meta.clockMin === 'number' ? t.meta.clockMin : 0, values: {}, who: {} };
    for (const [k, v] of values) {
      const [holder, key] = k.split('\n');
      const pair = relationParts(holder);
      if (v === undefined || !known.has(key) || (pair ? !(there(pair.from) && there(pair.to)) : holder !== 'world' && !there(holder))) continue;
      (rec.values[holder] ??= {})[key] = v;
    }
    const left = new Set((t.meta.left as string[] | undefined) ?? []);
    const here = new Set([...((t.meta.presentNpcIds as string[] | undefined) ?? []), ...((t.meta.entered as string[] | undefined) ?? [])].filter((x) => !left.has(x)));
    for (const oid of born.keys()) {
      if (!there(oid)) continue;
      const state = values.get(id(oid, STATE_KEY));
      rec.who[oid] = { place: here.has(oid) || deps.sheets.get(oid)?.isPlayer ? 'here' : 'away', awareness: 'awake', ...(typeof state === 'string' && state ? { state } : {}) };
    }
    out.set(t.id, rec);
  }
  return out;
}
