import { describe, it, expect, afterEach } from 'vitest';
import { mindsHarness, round } from './fixtures/minds.ts';
import type { MindsHarness } from './fixtures/minds.ts';
import { applyThoughtOps, opinionCeiling } from '../src/minds/service.ts';
import { normalizeCause, normalizeResult, parseOutcomes } from '../src/minds/thoughts.ts';
import { VariableDef, defProblems, relationHolder } from '../src/minds/variables.ts';
import { SCENARIO_TEMPLATES } from '../src/minds/templates.ts';

// Keeping opinions in proportion (docs/11 §5.7b), expectations (§5.11) and the character's nature (§2.7).

describe('opinions in proportion', () => {
  let h: MindsHarness;
  afterEach(() => h.close());
  const marta = () => h.idOf('Marta');
  const kael = () => h.app.sheets.player(h.storyId)!.objectId;
  const byText = (text: string) => h.app.thoughts.list(h.storyId, marta()).find((t) => t.text === text)!;

  it('in play an opinion of someone stops at 7; above that, one more point per scene', async () => {
    h = mindsHarness();
    await h.opening();
    const opening = h.app.stories.lastTurn(h.storyId)!.id;
    const r = applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 10, text: 'He is a liar.' }] }, 'self', opening);
    expect(byText('He is a liar.').importance).toBe(7);
    expect(r.notes.join(' ')).toContain('kept at 7/10');
    // The seeder and the user aren't held: a sister's love can start at 10.
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'feeling', about: '#tom', importance: 9, text: 'Tom is family to me.' }] }, 'seed');
    expect(byText('Tom is family to me.').importance).toBe(9);
    expect(opinionCeiling(h.app, h.storyId, marta(), h.idOf('Tom'))).toBe(10);

    // Revising raises by at most 2, and never past the ceiling.
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 3, text: 'He seems tired.' }] }, 'self');
    applyThoughtOps(h.app, h.storyId, marta(), { revise: [{ id: `t${byText('He seems tired.').seq}`, text: 'He is hiding something.', importance: 9 }] }, 'self');
    expect(byText('He is hiding something.').importance).toBe(5);

    // A new scene: the ceiling for Kael rises to 8 (she held 7 before it), not further.
    h.app.pipeline.newScene(h.storyId, { title: 'Later' });
    expect(opinionCeiling(h.app, h.storyId, marta(), kael())).toBe(8);
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 10, text: 'I hate him.' }] }, 'self');
    expect(byText('I hate him.').importance).toBe(8);
  });

  it('the prompts keep views in proportion and colour them by nature', async () => {
    h = mindsHarness();
    await h.opening();
    h.app.sheets.upsert(h.storyId, marta(), { nature: 'warm, kind-hearted, gentle with everyone; slow to think ill of anyone' });
    h.script.characters['Marta'] = [JSON.stringify({ say: '' })];
    h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
    h.script.narrator.push(round('Quiet.', { briefs: {} }));
    await h.play('I wait.');
    const req = h.requests('character:Marta').at(-1)!;
    expect(req.system).toContain('Your nature: warm, kind-hearted, gentle with everyone; slow to think ill of anyone');
    expect(req.system).toContain('A question left unanswered is not proof of anything');
    expect(req.system).toContain('ask one or two questions at a time');
    expect(req.messages.at(-1)!.content).toContain('Stay yourself: warm, kind-hearted, gentle with everyone; slow to think ill of anyone');
    const nar = h.requests('narrator').at(-1)!;
    expect(nar.messages.at(-1)!.content).toContain('  Nature: warm, kind-hearted, gentle with everyone; slow to think ill of anyone');
    expect(nar.system).toContain("A character's feelings and suspicions are theirs, never evidence.");
  });
});

describe('expectations', () => {
  let h: MindsHarness;
  afterEach(() => h.close());
  const marta = () => h.idOf('Marta');
  const all = () => h.app.thoughts.list(h.storyId, marta(), { includeRevoked: true });
  const pending = () => h.app.threads.pending(h.sessionOf(marta())).at(-1)!.content;
  const round2 = (reply: object) => {
    h.script.characters['Marta'] = [JSON.stringify({ say: '', ...reply })];
    h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
    h.script.narrator.push(round('Time passes.', { briefs: {}, spotlight: ['#marta'] }));
    return h.play('"Ask me anything."');
  };

  it('a character foresees; when it is wrong the view behind it weakens and it is told; when right, it strengthens', async () => {
    h = mindsHarness();
    await h.opening();
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 6, text: 'He is hiding something.' }] }, 'self');
    await round2({
      remember: [
        { kind: 'expectation', about: '#kael', confidence: 7, hope: 'fear', horizon: 'soon', basis: 't1', importance: 5, text: 'He will dodge my question about the ledger.' },
        { kind: 'expectation', about: '#tom', confidence: 6, hope: 'hope', horizon: 'today', importance: 4, text: 'Tom will back me up.' },
        { kind: 'expectation', confidence: 1, horizon: 'later', text: 'Maybe it rains tomorrow.' },
      ],
    });
    const [dodge, backup] = all().filter((t) => t.kind === 'expectation');
    expect([dodge.confidence, dodge.hope, dodge.horizon, dodge.basis]).toEqual([7, 'fear', 'soon', all()[0].id]);
    expect(backup.hope).toBe('hope');

    // Next round she sees them (not the 1/10 one) and says how they turned out.
    await round2({ outcomes: { [`t${dodge.seq}`]: 'missed', [`t${backup.seq}`]: 'met' } });
    const ask = h.requests('character:Marta').at(-1)!.messages.at(-1)!.content;
    expect(ask).toContain(`Your expectations (when something settles one, say how in "outcomes": met, partly, missed or moot; the rest stay open):\nt${dodge.seq}`);
    expect(ask).toContain('expectation about #kael · fear, 7/10 sure, matters 5, soon');
    expect(ask).toContain('Maybe it rains tomorrow'); // a guess is shown too (v2: from confidence 1 by default)
    expect(all().find((t) => t.id === dodge.id)!.status).toBe('missed');
    expect(all().find((t) => t.id === backup.id)!.status).toBe('met');
    expect(all()[0].importance).toBe(4); // "He is hiding something": 6 − 2
    expect(pending()).toContain("How your expectations turned out:\n- Relief: what you feared didn’t happen");
    expect(pending()).toContain('Rethink t1');
    expect(pending()).toContain('It came true, as you hoped');
  });

  it('a met expectation strengthens its basis, within the ceiling', async () => {
    h = mindsHarness();
    await h.opening();
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 7, text: 'He is dangerous.' }] }, 'self');
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'expectation', about: '#kael', confidence: 8, basis: 't1', text: 'He will reach for his knife.' }] }, 'self');
    applyThoughtOps(h.app, h.storyId, marta(), { outcomes: { t2: 'met' } }, 'self');
    expect(all()[0].importance).toBe(7); // already at the scene's ceiling
  });

  it('expectations expire with their horizon, and only a few stay open', async () => {
    h = mindsHarness();
    await h.opening();
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'expectation', horizon: 'soon', confidence: 5, text: 'Someone will come in soon.' }] }, 'self');
    for (let i = 0; i < 3; i++) await round2({});
    expect(all().find((t) => t.text === 'Someone will come in soon.')!.status).toBe('expired');

    const many = Array.from({ length: 7 }, (_, i) => ({ kind: 'expectation', horizon: 'later', confidence: 5, importance: i + 1, text: `Guess ${i + 1}.` }));
    for (const op of many) applyThoughtOps(h.app, h.storyId, marta(), { remember: [op] }, 'user');
    const open = h.app.thoughts.list(h.storyId, marta()).filter((t) => t.kind === 'expectation');
    expect(open).toHaveLength(6);
    expect(open.map((t) => t.text)).not.toContain('Guess 1.');
  });
});

describe('nature', () => {
  let h: MindsHarness;
  afterEach(() => h.close());

  it('the seeder writes it; a character seeded before natures existed gets one from a small job', async () => {
    h = mindsHarness();
    await h.opening();
    h.script.seeder.push(
      JSON.stringify({
        description: 'Marta runs the inn.',
        nature: 'warm, kind-hearted, gentle with everyone;\\nslow to think ill of anyone',
        thoughts: [
          { kind: 'opinion', about: '#kael', importance: 4, text: 'The stranger looks tired.' },
          { kind: 'expectation', about: '#kael', confidence: 6, hope: 'hope', horizon: 'soon', basis: 't1', text: 'He will pay honestly.' },
        ],
      }),
      JSON.stringify({ description: 'Tom drinks.' }),
    );
    await h.app.worker.drain();
    expect(h.app.sheets.get(h.idOf('Marta'))!.nature).toBe('warm, kind-hearted, gentle with everyone; slow to think ill of anyone');
    expect(h.app.sheets.get(h.idOf('Tom'))!.nature).toBe('');
    const [op, ex] = h.app.thoughts.list(h.storyId, h.idOf('Marta'));
    expect(ex.basis).toBe(op.id); // the seeder's expectation keeps its basis

    // Tom has a mind but no nature: the next round asks for one.
    h.script.characters['Marta'] = [JSON.stringify({ say: '' })];
    h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
    h.script.narrator.push(round('Quiet.', { briefs: {} }));
    await h.play('I wait.');
    h.script.seeder.push(JSON.stringify({ nature: 'nervous, jumpy, easily frightened; loyal to whoever buys the drinks' }));
    await h.app.worker.drain();
    expect(h.app.sheets.get(h.idOf('Tom'))!.nature).toBe('nervous, jumpy, easily frightened; loyal to whoever buys the drinks');
    expect(h.requests('seeder').at(-1)!.messages[0].content).toContain('Their description:\nTom drinks.');
  });
});

describe('expectations v2: results, causes and consequences', () => {
  let h: MindsHarness;
  afterEach(() => {
    (h as MindsHarness | undefined)?.close();
    h = undefined as never;
  });
  const marta = () => h.idOf('Marta');
  const kael = () => h.app.sheets.player(h.storyId)!.objectId;
  const all = () => h.app.thoughts.list(h.storyId, marta(), { includeRevoked: true });
  const bySeq = (seq: number) => all().find((t) => t.seq === seq)!;
  const pending = () => h.app.threads.pending(h.sessionOf(marta())).map((p) => p.content).join('\n');
  const trust = () => h!.app.variables.getValue(h!.storyId, 'trust', relationHolder({ mutual: false }, marta(), kael())) ?? 5;
  const composure = () => h!.app.variables.getValue(h!.storyId, 'composure', marta()) ?? 7;
  const expectAbout = (text: string, extra: object = {}) =>
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'expectation', about: '#kael', confidence: 5, hope: 'hope', horizon: 'later', text, ...extra }] }, 'self').added[0];
  const close = (seq: number, result: string, extra: object = {}) => applyThoughtOps(h.app, h.storyId, marta(), { outcomes: [{ id: `t${seq}`, result, ...extra }] }, 'self');
  /** Trust toward the person (relation, moves +1 / −2) and composure (character, −1 on a surprise), as in the templates. */
  const withDefs = async () => {
    h = mindsHarness();
    await h.opening();
    const defs = h.app.variables.listDefs(h.storyId);
    h.app.variables.replaceDefs(h.storyId, [
      ...defs,
      VariableDef.parse({ key: 'trust', label: 'Trust', type: 'number', min: 0, max: 10, default: 5, scope: 'relation', visibility: 'self', changedBy: ['narrator', 'self'], expectations: { good: 1, bad: -2 } }),
      VariableDef.parse({ key: 'composure', label: 'Composure', type: 'number', min: 0, max: 10, default: 7, visibility: 'self', changedBy: ['narrator'], expectations: { surprise: -1 } }),
      VariableDef.parse({ key: 'secret_grudge', label: 'Grudge', type: 'number', min: 0, max: 10, default: 0, scope: 'relation', visibility: 'hidden', changedBy: ['narrator'], expectations: { bad: 2 } }),
    ]);
  };

  it('reads results and causes as models write them, and says what it could not read', () => {
    expect(parseOutcomes({ t1: 'met', t2: 'Came true!', t3: true, t4: 'half', t5: "didn't happen", t6: 'no longer relevant', t7: 'not yet' }).outcomes.map((o) => o.result)).toEqual([
      'met', 'met', 'met', 'partly', 'missed', 'moot', 'open',
    ]);
    const r = parseOutcomes([
      { id: 't3', outcome: 'missed', fault: 'not their fault', reason: 'the bridge was out' },
      { expectation: 9, status: 'wrong', blame: 'them' },
      { id: 't4', result: 'perhaps' },
      't5: met',
      'nonsense',
    ]);
    expect(r.outcomes).toEqual([
      { id: 't3', result: 'missed', cause: 'circumstance', why: 'the bridge was out' },
      { id: '9', result: 'missed', cause: 'them' },
      { id: 't5', result: 'met' },
    ]);
    expect(r.unread).toEqual(['t4: "perhaps"', '"nonsense"']);
    expect(parseOutcomes({ t2: { result: 'missed', cause: 'me' } }).outcomes).toEqual([{ id: 't2', result: 'missed', cause: 'me' }]);
    expect(normalizeCause('#kael')).toBe('them');
    expect(normalizeResult('partly met')).toBe('partly');
  });

  it('partly and moot close it; "open" and silence keep it open; unread entries are told back', async () => {
    await withDefs();
    const a = expectAbout('He will pay in full.');
    const b = expectAbout('He will stay the night.');
    const c = expectAbout('He will tell me his name.');
    const r = applyThoughtOps(h.app, h.storyId, marta(), { outcomes: { [`t${a.seq}`]: 'partly', [`t${b.seq}`]: 'moot', [`t${c.seq}`]: 'not yet', t99: 'met', tx: 'maybe' } }, 'self');
    expect([bySeq(a.seq).status, bySeq(b.seq).status, bySeq(c.seq).status]).toEqual(['partly', 'moot', 'active']);
    expect(r.outcomes[0]).toBe(`Only part of what you hoped for came true (t${a.seq}): He will pay in full.`);
    expect(r.outcomes[1]).toBe(`No longer in question (t${b.seq}): He will stay the night.`);
    expect(r.notes.join(' ')).toContain('Not closed: t99 is not one of your expectations.');
    expect(r.notes.join(' ')).toContain('Not read in "outcomes": tx: "maybe"');
    expect(trust()).toBe(5); // half of +1 is nothing; moot moves nothing
  });

  it('good and bad are not met and missed: a fear that does not come true is good news', async () => {
    await withDefs();
    // A hope that came true, by their choice: trust up.
    close(expectAbout('He will keep his word.').seq, 'met', { cause: 'them' });
    expect(trust()).toBe(6);
    // A fear that didn't come true, by their choice: trust up too.
    const fear = expectAbout('He will rob me.', { hope: 'fear' });
    const r = close(fear.seq, 'missed', { cause: 'them' });
    expect(trust()).toBe(7);
    expect(r.outcomes[0]).toContain('Relief: what you feared didn’t happen');
    expect(r.outcomes[0]).toContain('Your Trust toward #kael 6 → 7.');
    // A fear that came true, by their choice: trust down by 2.
    close(expectAbout('He will lie to me.', { hope: 'fear' }).seq, 'met', { cause: 'them' });
    expect(trust()).toBe(5);
  });

  it('empathy: no blame when they had a reason, half the blame when it is unclear, and the view behind it stands', async () => {
    await withDefs();
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 6, text: 'He is reliable.' }] }, 'self');
    const basis = all()[0];
    const r = close(expectAbout('He will be back by noon.', { basis: `t${basis.seq}` }).seq, 'missed', { cause: 'circumstance', why: 'the river flooded' });
    expect(trust()).toBe(5);
    expect(bySeq(basis.seq).importance).toBe(6);
    expect(r.outcomes[0]).toBe(
      `Disappointment: what you hoped for didn’t happen (t${basis.seq + 1}): He will be back by noon. (the river flooded). There was a reason they couldn’t help, so t${basis.seq} stands.`,
    );
    // Unclear: half the blame (−2 → −1), and the view behind it weakens.
    close(expectAbout('He will bring the money.', { basis: `t${basis.seq}` }).seq, 'missed');
    expect(trust()).toBe(4);
    expect(bySeq(basis.seq).importance).toBe(4);
    // Their own choice: the full −2. Luck that went well earns nothing.
    close(expectAbout('He will help me carry the barrels.').seq, 'missed', { cause: 'them' });
    expect(trust()).toBe(2);
    close(expectAbout('He will find my ring.').seq, 'met', { cause: 'circumstance' });
    expect(trust()).toBe(2);
    // A hidden variable moves too, but she isn't told about it.
    expect(h.app.variables.getValue(h.storyId, 'secret_grudge', relationHolder({ mutual: false }, marta(), kael()))).toBe(3);
    expect(r.outcomes[0]).not.toContain('Grudge');
  });

  it('a surprise shakes the owner: composure drops and it is told to let it show', async () => {
    await withDefs();
    const sure = expectAbout('He will pay, as always.', { confidence: 9 });
    const r = close(sure.seq, 'missed', { cause: 'them' });
    expect(composure()).toBe(6);
    expect(r.outcomes[0]).toContain('You were 9/10 sure: it shakes you. Let it show in how you are now ("state").');
    const doubt = expectAbout('Maybe he is a royal courier.', { confidence: 2, hope: 'neutral' });
    const r2 = close(doubt.seq, 'met');
    expect(composure()).toBe(5);
    expect(r2.outcomes[0]).toContain('You hardly believed it (2/10)');
    // Not a surprise: an ordinary hit.
    close(expectAbout('He will order ale.', { confidence: 6, hope: 'neutral' }).seq, 'met');
    expect(composure()).toBe(5);
  });

  it('the settings tune it: no drop for a miss, a bigger raise for a hit', async () => {
    await withDefs();
    const story = h.app.stories.getStory(h.storyId)!;
    h.app.stories.updateStory(h.storyId, { settings: { ...story.settings, minds: { ...story.settings.minds, expectationMissDrop: 0, expectationMetRaise: 2, expectationSurpriseAt: 10 } } });
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'opinion', about: '#kael', importance: 4, text: 'He is honest.' }] }, 'self');
    const basis = all()[0];
    close(expectAbout('He will pay.', { basis: `t${basis.seq}`, confidence: 9 }).seq, 'missed', { cause: 'them' });
    expect(bySeq(basis.seq).importance).toBe(4);
    expect(composure()).toBe(7); // 9/10 is no surprise when only 10 counts
    close(expectAbout('He will pay tomorrow.', { basis: `t${basis.seq}` }).seq, 'met', { cause: 'them' });
    expect(bySeq(basis.seq).importance).toBe(6); // +2, not the default +1
  });

  it('a horizon counts only the rounds its owner took part in, and the owner hears when one runs out', async () => {
    h = mindsHarness();
    await h.opening();
    applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'expectation', horizon: 'soon', confidence: 5, text: 'Someone will knock soon.' }] }, 'self');
    const ex = all()[0];
    const quiet = () => {
      h.script.characters['Marta'] = [JSON.stringify({ say: '' })];
      h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
      h!.script.narrator.push(round('Time passes.', { briefs: {}, spotlight: ['#marta'] }));
      return h!.play('I wait.');
    };
    // Asleep for three rounds: she isn't called, so they don't count.
    h.app.sheets.upsert(h.storyId, marta(), { awareness: 'asleep' });
    for (let i = 0; i < 3; i++) await quiet();
    expect(bySeq(ex.seq).status).toBe('active');
    expect(bySeq(ex.seq).openRounds).toBe(0);
    // Three lines of a direct conversation don't count either.
    h.app.sheets.upsert(h.storyId, marta(), { awareness: 'awake' });
    for (let i = 0; i < 3; i++) {
      h.script.characters['Marta'] = [JSON.stringify({ say: 'Hm.' })];
      await h.play('"Well?"', { dialogue: { partner: marta() } });
    }
    expect(bySeq(ex.seq).status).toBe('active');
    // The narrator's wrap-up after the conversation doesn't call her either.
    await quiet();
    expect(bySeq(ex.seq).openRounds).toBe(0);
    // Three rounds she takes part in: it runs out, and she is told.
    for (let i = 0; i < 3; i++) await quiet();
    expect(bySeq(ex.seq).status).toBe('expired');
    expect(pending()).toContain(`Expectations that ran out:\n- You never found out whether it would happen (t${ex.seq}, now closed): Someone will knock soon.`);
  });

  it('outcomes in a round reach the owner, with the new prompt and the wire schema', async () => {
    h = mindsHarness();
    await h.opening();
    const ex = applyThoughtOps(h.app, h.storyId, marta(), { remember: [{ kind: 'expectation', about: '#kael', hope: 'fear', confidence: 6, horizon: 'today', text: 'He is here to collect a debt.' }] }, 'self').added[0];
    h.script.characters['Marta'] = [JSON.stringify({ say: '', outcomes: [{ id: `t${ex.seq}`, result: 'missed', cause: 'them', why: 'he only wants a room' }] })];
    h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
    h.script.narrator.push(round('Time passes.', { briefs: {}, spotlight: ['#marta'] }));
    await h.play('"Just a room, please."');
    expect(bySeq(ex.seq).status).toBe('missed');
    expect(pending()).toContain(`How your expectations turned out:\n- Relief: what you feared didn’t happen (t${ex.seq}): He is here to collect a debt. (he only wants a room).`);
    const req = h.requests('character:Marta').at(-1)!;
    expect(req.system).toContain('"cause", for one about someone: who made it turn out this way.');
    expect(req.system).toContain('someone who had a good reason isn\'t to blame');
  });

  it('the templates move trust and composure with expectations; a world variable cannot', () => {
    const trustDef = SCENARIO_TEMPLATES.find((t) => t.id === 'relationships')!.variables.find((v) => v.key === 'trust')!;
    expect(trustDef.type === 'number' && trustDef.expectations).toEqual({ good: 1, bad: -2, surprise: 0 });
    const comp = SCENARIO_TEMPLATES.find((t) => t.id === 'intrigue')!.variables.find((v) => v.key === 'composure')!;
    expect(comp.type === 'number' && comp.expectations).toEqual({ good: 0, bad: 0, surprise: -1 });
    expect(defProblems(VariableDef.parse({ key: 'alarm', label: 'Alarm', type: 'number', scope: 'world', visibility: 'public', expectations: { bad: 1 } }))).toEqual([
      "'alarm': a world variable can't move with a character's expectations",
    ]);
    // All zero is the same as none.
    const none = VariableDef.parse({ key: 'x', label: 'X', type: 'number', expectations: { good: 0 } });
    expect(none.type === 'number' && none.expectations).toBeUndefined();
  });
});
