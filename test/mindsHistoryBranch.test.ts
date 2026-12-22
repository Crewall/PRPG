import { describe, it, expect, afterEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { mindsHarness, round } from './fixtures/minds.ts';
import type { MindsHarness } from './fixtures/minds.ts';
import { registerHttpRoutes } from '../src/api/http.ts';
import { VariableDef } from '../src/minds/variables.ts';
import { packSnapshot, unpackSnapshot } from '../src/db/stores/snapshotStore.ts';

// Every round's values are kept (docs/10 §10d), and a story can be continued from any of them as a copy (§10e).

const ROLL = { '#marta': { place: 'here', awareness: 'awake', state: 'same' }, '#tom': { place: 'here', awareness: 'awake', state: 'same' } };

describe('the record of every round, and branches', () => {
  let h: MindsHarness;
  let server: FastifyInstance;
  afterEach(async () => {
    await server?.close();
    h.close();
  });
  const start = async () => {
    h = mindsHarness();
    server = Fastify();
    await registerHttpRoutes(server, h.app);
    await h.opening();
  };
  /** One round in which Marta acts; the alarm ends at `alarm`. */
  const step = async (n: number, alarm: number, extra: object = {}, storyId = h.storyId) => {
    h.script.characters['Marta'] = [JSON.stringify({ say: '', state: `State ${n}.`, remember: [{ kind: 'note', importance: 5, text: `Thought ${n}.`, tags: [`n${n}`] }] })];
    h.script.characters['Tom'] = [JSON.stringify({ pass: true })];
    h.script.narrator.push(round(`Prose ${n}.`, { briefs: { '#marta': `Brief ${n}.` }, said: [], roll: ROLL, world: { alarm }, minutes: 10, ...extra }));
    const errors: string[] = [];
    const marta = h.app.memory.findByName(storyId, 'Marta')!.id;
    await h.app.pipeline.run(storyId, `I do thing ${n}.`, { accepted() {}, status() {}, delta() {}, final() {}, rejected() {}, error: (_i, m) => errors.push(m) }, { force: [marta] });
    expect(errors).toEqual([]);
  };
  const get = async (url: string) => (await server.inject({ method: 'GET', url })).json();
  const history = (storyId = h.storyId, adv = true) => get(`/api/stories/${storyId}/history${adv ? '?advanced=1' : ''}`);
  const turns = (storyId = h.storyId) => h.app.stories.listTurns(storyId);
  /** Everything a story holds, with ids and times taken out, to compare two stories. */
  const essence = (storyId: string) => {
    const name = (oid: string) => oid.split('>').map((x) => h.app.memory.getObject(x)?.name ?? x).join('>');
    const db = h.app.db;
    return {
      turns: turns(storyId).map((t) => [t.index, t.playerInput, t.narration, t.status]),
      clock: h.app.stories.getStory(storyId)!.clockMin,
      here: h.app.stories.getScene(h.app.stories.getStory(storyId)!.currentSceneId!)!.activeNpcIds.map(name),
      sheets: h.app.sheets.listForStory(storyId).map((s) => [name(s.objectId), s.state, s.nearby, s.whereabouts, s.isPlayer]),
      values: db.prepare(`SELECT holder, def_key, value_json FROM variable_values WHERE story_id = ? ORDER BY def_key, rowid`).all<{ holder: string; def_key: string; value_json: string }>(storyId).map((v) => [name(v.holder), v.def_key, v.value_json]).sort(),
      thoughts: h.app.sheets.listForStory(storyId).flatMap((s) => h.app.thoughts.list(storyId, s.objectId, { includeRevoked: true }).map((t) => [name(s.objectId), t.seq, t.text, t.status, t.tags])),
      threads: h.app.agents.listSessions(storyId).filter((s) => s.role === 'character' || s.role === 'narrator').map((s) => [
        s.npcObjectId ? name(s.npcObjectId) : s.role,
        h.app.threads.log(s.id).map((m) => [m.role, m.content]),
        h.app.threads.pending(s.id).map((m) => m.content),
      ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      changes: h.app.variables.listChanges(storyId, { limit: 500 }).map((c) => [name(c.holder), c.key, c.new, c.result]),
    };
  };

  it('a snapshot packs small and reads back, also the plain JSON of older ones', () => {
    const p = { capturedAt: 1, sheets: Array.from({ length: 50 }, () => ({ state: 'Tired “and” wet.' })) } as never;
    expect(unpackSnapshot(packSnapshot(p))).toEqual(p);
    expect(unpackSnapshot(JSON.stringify(p))).toEqual(p);
    expect(packSnapshot(p).length).toBeLessThan(JSON.stringify(p).length / 4);
    h = mindsHarness();
  });

  it('records every value and where everyone was, N/A before a variable existed; the transcript stays light', async () => {
    await start();
    await step(1, 1);
    const defs = h.app.variables.listDefs(h.storyId);
    h.app.variables.replaceDefs(h.storyId, [...defs, VariableDef.parse({ key: 'mood', label: 'Mood', type: 'text', default: 'calm', visibility: 'public', changedBy: ['narrator'] })]);
    await step(2, 3, { vars: [{ who: '#marta', key: 'mood', set: 'cross' }], roll: { ...ROLL, '#tom': { place: 'nearby', where: 'in the yard' } } });
    const t = await history();
    const marta = h.idOf('Marta');
    const tom = h.idOf('Tom');
    expect(t.groups.map((g: { label: string }) => g.label)).toEqual(expect.arrayContaining(['The world', 'Marta', 'Tom', 'Kael']));
    expect(t.rounds.map((r: any) => r.cells.world.alarm.value)).toEqual([0, 1, 3]);
    expect(t.rounds.map((r: any) => r.cells[marta].mood?.text ?? null)).toEqual([null, null, 'cross']);
    expect(t.rounds.map((r: any) => r.cells[marta].$state.text)).toEqual(['—', 'State 1.', 'State 2.']);
    expect(t.rounds.map((r: any) => r.cells[tom].$place.text)).toEqual(['here', 'here', 'nearby (in the yard)']);
    expect(t.rounds.map((r: any) => r.time)).toEqual(['Day 1, 08:15', 'Day 1, 08:25', 'Day 1, 08:35']);
    expect(t.rounds.some((r: any) => r.rebuilt)).toBe(false);
    // Not for the player's eyes: hidden variables, others' states and places.
    const plain = await history(h.storyId, false);
    expect(JSON.stringify(plain)).not.toMatch(/suspicion|State 1|yard/);
    expect(plain.rounds.at(-1).cells.world.alarm.value).toBe(3);
    // Nor for the AIs, nor in the transcript the page loads.
    expect((await get(`/api/stories/${h.storyId}/turns`)).every((x: { meta: object }) => !('record' in x.meta))).toBe(true);
    expect(turns().at(-1)!.meta.record).toBeDefined();
  });

  it('rounds from before the record are rebuilt from the change log', async () => {
    await start();
    await step(1, 1);
    await step(2, 4);
    for (const t of turns()) h.app.db.prepare(`UPDATE turns SET meta_json = json_remove(meta_json, '$.record') WHERE id = ?`).run(t.id);
    await step(3, 5);
    const t = await history();
    const marta = h.idOf('Marta');
    expect(t.rounds.map((r: any) => [r.cells.world.alarm.value, r.cells[marta].$state.text, !!r.rebuilt])).toEqual([[0, '—', true], [1, 'State 1.', true], [4, 'State 2.', true], [5, 'State 3.', false]]);
    expect(t.rounds[1].cells[marta].health.value).toBe(10); // never changed: as it is
  });

  it('every round can be returned to, not only the last sixteen', async () => {
    await start();
    for (let n = 1; n <= 20; n++) await step(n, n % 5);
    expect(h.app.snapshots.turnIds(h.storyId).size).toBe(21);
    const listed = await get(`/api/stories/${h.storyId}/turns`);
    expect(listed.every((t: { redoable: boolean; branchable: boolean }) => t.redoable && t.branchable)).toBe(true);
  });

  it('a branch is the story as it stood after that round, and the two go on apart', async () => {
    await start();
    await step(1, 1);
    await step(2, 2, { vars: [{ who: '#tom', key: 'suspicion', set: 55 }] });
    const atTwo = essence(h.storyId);
    await step(3, 5, { roll: { ...ROLL, '#tom': { place: 'away' } } });
    await step(4, 0);
    const original = essence(h.storyId);

    const turnTwo = turns()[2];
    const res = await server.inject({ method: 'POST', url: `/api/stories/${h.storyId}/turns/${turnTwo.id}/branch` });
    expect(res.statusCode).toBe(200);
    const { id: copy, title } = res.json();
    expect(title).toBe('Inn (branch, round 3)');
    expect(essence(copy)).toEqual(atTwo);
    expect(essence(h.storyId)).toEqual(original);
    // Nothing of the original is referred to.
    const own = new Set([h.storyId, ...turns().map((t) => t.id), ...h.app.sheets.listForStory(h.storyId).map((s) => s.objectId)]);
    const dump = ['stories WHERE id', 'turns WHERE story_id', 'scenes WHERE story_id', 'thoughts WHERE story_id', 'variable_changes WHERE story_id', 'character_met WHERE story_id', 'agent_sessions WHERE story_id'].map((q) => JSON.stringify(h.app.db.prepare(`SELECT * FROM ${q} = ?`).all(copy))).join('\n');
    for (const x of own) expect(dump).not.toContain(x);
    expect(h.app.stories.getStory(copy)!.settings.playerObjectId ?? null).toBe(h.app.stories.getStory(h.storyId)!.settings.playerObjectId ? h.app.sheets.player(copy)!.objectId : null);

    // The copy plays on; the original doesn't notice. Its thread is the old one, continued.
    await step(9, 4, {}, copy);
    expect(h.app.variables.getValue(copy, 'alarm', 'world')).toBe(4);
    expect(essence(h.storyId)).toEqual(original);
    const ask = h.requests('character:Marta').at(-1)!.messages;
    expect(ask.map((m) => m.content).join('\n')).toContain('Brief 1.');
    expect(ask.map((m) => m.content).join('\n')).not.toContain('Brief 3.');
    expect((await history(copy)).rounds).toHaveLength(4);

    // Its own earlier rounds can be taken back, down to the first, without touching the original.
    await h.app.pipeline.rewind(copy);
    expect(essence(copy)).toEqual(atTwo);
    for (let i = 0; i < 2; i++) await h.app.pipeline.rewind(copy);
    expect(turns(copy)).toHaveLength(1);
    expect(essence(h.storyId)).toEqual(original);
    // And the original can still go back to where the branch was made.
    for (let i = 0; i < 2; i++) await h.app.pipeline.rewind(h.storyId);
    expect(essence(h.storyId)).toEqual(atTwo);
  });

  it('branches from the last round, from a branch, and says why it can’t', async () => {
    await start();
    await step(1, 1);
    const last = h.app.pipeline.branch(h.storyId, turns().at(-1)!.id) as { id: string; title: string };
    expect(essence(last.id)).toEqual(essence(h.storyId));
    const again = h.app.pipeline.branch(last.id, turns(last.id)[0].id) as { id: string; title: string };
    expect(again.title).toBe('Inn (branch, round 1)');
    expect(turns(again.id)).toHaveLength(1);
    expect(h.app.pipeline.branch(h.storyId, 'nope')).toMatchObject({ status: 404 });
    h.app.snapshots.drop(turns()[1].id); // from before every round was kept
    expect(h.app.pipeline.branch(h.storyId, turns()[0].id)).toMatchObject({ status: 409, error: expect.stringContaining('before every round was saved') });
    expect((await get(`/api/stories/${h.storyId}/turns`)).map((t: { branchable: boolean }) => t.branchable)).toEqual([false, true]);
  });

  it('a row number is never used twice, so one story’s undone rows can’t end up in another’s', async () => {
    await start();
    await step(1, 1);
    const top = () => h.app.db.prepare(`SELECT MAX(rowid) AS m FROM agent_messages`).get<{ m: number }>()!.m;
    const before = top();
    await h.app.pipeline.rewind(h.storyId);
    expect(top()).toBeLessThan(before);
    await step(2, 1);
    const first = h.app.db.prepare(`SELECT MIN(rowid) AS m FROM agent_messages WHERE turn_id = ?`).get<{ m: number }>(turns().at(-1)!.id)!.m;
    expect(first).toBeGreaterThan(before);
  });
});
