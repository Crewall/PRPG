import type { Db, Row } from '../db.ts';
import { id } from '../../util/id.ts';
import { packSnapshot, unpackSnapshot } from './snapshotStore.ts';
import type { SnapshotPayload } from './snapshotStore.ts';

// Branching (docs/10 §10e): a separate copy of a story as it stood right after one of its rounds. The state comes from
// that moment's snapshot; the transcript, the change log and the earlier rounds with their snapshots are copied up to
// it. Every row gets a new id, and every place one of the copied ids stands (holder columns, JSON, pairs) follows, so
// the two stories share nothing. The original isn't touched.

/** Ids are 16 characters of A–Z a–z 0–9 - _ (util/id.ts); only ones that were copied are ever replaced. */
const TOKEN = /[A-Za-z0-9_-]{16,}/g;

export function createBranchStore(db: Db) {
  const columnsOf = new Map<string, Set<string>>();
  const columns = (table: string) => {
    if (!columnsOf.has(table)) columnsOf.set(table, new Set(db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>().map((r) => r.name)));
    return columnsOf.get(table)!;
  };

  return {
    /** Copy `storyId` up to and including the turn at `turnIndex`, whose state afterwards is `state`. Returns the new id. */
    branch(storyId: string, turnIndex: number, state: SnapshotPayload, title: string): string {
      return db.transaction(() => {
        const ids = new Map<string, string>();
        const fresh = (rows: Row[]) => {
          for (const r of rows) ids.set(r.id as string, id());
        };
        const remap = (text: string) => text.replace(TOKEN, (t) => ids.get(t) ?? t);
        const insert = (table: string, row: Row, more: Row = {}) => {
          const all: Row = { ...row, ...more };
          const cols = Object.keys(all).filter((c) => c === 'rowid' || columns(table).has(c));
          db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
            ...cols.map((c) => (typeof all[c] === 'string' ? remap(all[c] as string) : all[c] ?? null)),
          );
        };

        const story = db.prepare(`SELECT * FROM stories WHERE id = ?`).get<Row>(storyId)!;
        const turns = db.prepare(`SELECT * FROM turns WHERE story_id = ? AND idx <= ? ORDER BY idx`).all<Row>(storyId, turnIndex);
        const defs = db.prepare(`SELECT * FROM variable_defs WHERE story_id = ?`).all<Row>(storyId);
        const rules = db.prepare(`SELECT * FROM rules WHERE story_id = ?`).all<Row>(storyId);
        const sessions = new Set(state.sessions.map((s) => s.id as string));
        const messages = db
          .prepare(`SELECT m.rowid AS rowid_, m.* FROM agent_messages m JOIN agent_sessions s ON s.id = m.session_id WHERE s.story_id = ? AND m.rowid <= ? ORDER BY m.rowid`)
          .all<Row>(storyId, state.messageRowidWatermark)
          .filter((m) => sessions.has(m.session_id as string));
        const changes = db
          .prepare(`SELECT rowid AS rowid_, * FROM variable_changes WHERE story_id = ? AND rowid <= ? ORDER BY rowid`)
          .all<Row>(storyId, state.varChangeRowidWatermark ?? 0);

        const newStory = id();
        ids.set(storyId, newStory);
        for (const rows of [turns, defs, rules, state.sessions, messages, changes, state.scenes, state.summaries, state.objects, state.facts, state.links, state.suggestions, state.thoughts ?? []]) fresh(rows);

        // The story row: its settings as they are now, its place and clock as they were.
        const settings = JSON.parse(story.settings_json as string) as { playerObjectId?: string | null };
        if (settings.playerObjectId && !ids.has(settings.playerObjectId)) settings.playerObjectId = null; // not in the story yet back then
        const now = Date.now();
        insert('stories', story, {
          title,
          settings_json: JSON.stringify(settings),
          current_scene_id: state.currentSceneId,
          ...(state.clockMin !== undefined ? { clock_min: state.clockMin } : {}),
          status: 'active',
          created_at: now,
          updated_at: now,
        });

        for (const r of state.objects) insert('memory_objects', r);
        for (const r of state.facts) insert('memory_facts', r);
        for (const r of state.links) insert('knowledge_links', r);
        for (const r of state.scenes) insert('scenes', r);
        for (const r of turns) insert('turns', r);
        for (const r of state.sessions) insert('agent_sessions', r);
        for (const r of state.summaries) insert('story_summaries', r);
        for (const r of state.suggestions) insert('memory_suggestions', r);
        for (const r of state.npcProfiles ?? []) insert('npc_profiles', r);
        for (const r of state.sheets ?? []) insert('character_sheets', r);
        for (const r of defs) insert('variable_defs', r);
        for (const r of rules) insert('rules', r);
        const keys = new Set(defs.map((d) => d.key as string));
        for (const r of state.variableValues ?? []) if (keys.has(r.def_key as string)) insert('variable_values', r);
        for (const r of state.thoughts ?? []) insert('thoughts', r);
        for (const r of state.thoughtTags ?? []) insert('thought_tags', r);
        for (const r of state.names ?? []) insert('name_knowledge', r);
        for (const r of state.ties ?? []) insert('character_ties', r);
        for (const r of state.met ?? []) insert('character_met', r);

        // The transcript and the change log, in order, on new row numbers. Flags that changed since (delivered, folded
        // into a recap) go back to what they were.
        const flags = state.messageFlags ? new Map(state.messageFlags.map((f) => [f.id, f])) : undefined;
        const copyRows = (table: 'agent_messages' | 'variable_changes', rows: Row[], patch: (r: Row) => Row) => {
          let next = Number(
            db.prepare(`SELECT MAX(COALESCE((SELECT MAX(rowid) FROM ${table}), 0), (SELECT floor FROM rowid_floors WHERE name = ?)) AS n`).get<{ n: number }>(table)!.n,
          );
          const base = next;
          const at: [number, number][] = [];
          for (const r of rows) {
            next++;
            at.push([Number(r.rowid_), next]);
            const { rowid_: _old, ...rest } = r;
            insert(table, { rowid: next, ...rest }, patch(r));
          }
          /** The copy's row number for "everything up to row n" of the original. */
          return (n: number) => {
            let lo = 0;
            let hi = at.length;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (at[mid][0] <= n) lo = mid + 1;
              else hi = mid;
            }
            return lo ? at[lo - 1][1] : base;
          };
        };
        const messageAt = copyRows('agent_messages', messages, (m) => {
          // Not flagged back then means a plain log line.
          const f = flags?.get(m.id as string);
          return flags ? { kind: f?.kind ?? 'log', compacted: f?.compacted ?? 0 } : {};
        });
        const changeAt = copyRows('variable_changes', changes, () => ({}));

        // Its earlier rounds can be written again, or branched from, too.
        for (const s of db.prepare(`SELECT * FROM turn_snapshots WHERE story_id = ? AND turn_index <= ? ORDER BY turn_index`).all<Row>(storyId, turnIndex)) {
          const was = unpackSnapshot(s.payload_json as string);
          // Something it holds may be gone since (merged, deleted): it needs a new id too, or going back to that round
          // in the copy would write over the original's rows.
          for (const rows of Object.values(was)) {
            if (Array.isArray(rows)) for (const r of rows as Row[]) if (typeof r.id === 'string' && !ids.has(r.id)) ids.set(r.id, id());
          }
          const p = JSON.parse(remap(JSON.stringify(was))) as SnapshotPayload;
          p.messageRowidWatermark = messageAt(p.messageRowidWatermark);
          if (p.varChangeRowidWatermark !== undefined) p.varChangeRowidWatermark = changeAt(p.varChangeRowidWatermark);
          db.prepare(`INSERT INTO turn_snapshots (turn_id, story_id, turn_index, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`).run(
            ids.get(s.turn_id as string), newStory, s.turn_index, packSnapshot(p), s.created_at,
          );
        }
        return newStory;
      });
    },
  };
}

export type BranchStore = ReturnType<typeof createBranchStore>;
