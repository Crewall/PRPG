import { describe, it, expect, afterEach } from 'vitest';
import { mindsHarness, round } from './fixtures/minds.ts';
import type { MindsHarness } from './fixtures/minds.ts';
import { VariableDef, coerce, matchDef } from '../src/minds/variables.ts';

// World variables kept up to date (docs/11 §4.10): the narrator states each one every round, slips of format are
// understood, and what can't be applied is told to it.

const world = (key: string, x: object = {}) =>
  VariableDef.parse({ key, label: key, type: 'number', min: 0, max: 24, default: 8, scope: 'world', visibility: 'public', changedBy: ['narrator'], ...x });

describe('world variables', () => {
  let h: MindsHarness;
  afterEach(() => h.close());
  const value = (k: string) => h.app.variables.getValue(h.storyId, k, 'world');
  const narratorAsk = () => h.requests('narrator').at(-1)!.messages.at(-1)!.content;
  const setup = async (defs: ReturnType<typeof world>[]) => {
    h = mindsHarness();
    await h.opening();
    h.app.variables.replaceDefs(h.storyId, defs);
  };
  const quiet = () => {
    h.script.characters['Marta'] = [JSON.stringify({ say: '' })];
    h.script.characters['Tom'] = [JSON.stringify({ say: '' })];
  };

  it('the narrator is shown every world variable with its guide, and its stated values apply', async () => {
    await setup([world('time', { label: 'Time (hours)', unit: 'hours', changeGuide: 'Update it whenever the time of the story moves' }), world('alarm', { default: 0 })]);
    quiet();
    h.script.narrator.push(round('An hour passes.', { briefs: {}, minutes: 60, world: { time: '9 hours', alarm: 0 } }));
    const clock = h.app.stories.getStory(h.storyId)!.clockMin;
    const c = await h.play('I wait.');
    expect(narratorAsk()).toContain('World variables: in "world", state each one');
    expect(narratorAsk()).toContain('- "time": now 8/24 hours. Update it whenever the time of the story moves.');
    expect(value('time')).toBe(9);
    expect(value('alarm')).toBeUndefined(); // restated as it was: no change logged
    expect(h.app.stories.getStory(h.storyId)!.clockMin).toBe(clock + 60); // the app's own clock, apart from the variable
    expect(c.final?.meta.blockProblems).toBeUndefined();
  });

  it('format slips are understood: no holder, "#world", another spelling, a map, a wrong holder', async () => {
    await setup([world('a'), world('b'), world('time'), world('d'), world('e')]);
    quiet();
    h.script.narrator.push(round('Q.', { briefs: {}, vars: [{ key: 'a', set: 9 }, { who: '#world', key: 'b', set: 9 }, { who: 'world', key: 'Time', set: 9 }, { who: '#marta', key: 'd', delta: 1 }, { who: 'the world', key: 'e', set: '9' }] }));
    await h.play('I wait.');
    expect(['a', 'b', 'time', 'd', 'e'].map(value)).toEqual([9, 9, 9, 9, 9]);
    quiet();
    h.script.narrator.push(round('Q.', { briefs: {}, vars: { a: 10, b: { delta: 2 } }, world: { a: 9, d: 12 } }));
    await h.play('I wait.');
    // "world" restating the old value of `a` doesn't cancel the change in "vars"; a new value in "world" does count.
    expect(['a', 'b', 'd'].map(value)).toEqual([10, 11, 12]);
  });

  it('what was not applied, and what was left out, is told to the narrator with the next round', async () => {
    await setup([world('time'), world('alarm')]);
    quiet();
    h.script.narrator.push(round('Q.', { briefs: {}, world: { time: 'late' }, vars: [{ who: '#marta', key: 'courage', set: 3 }] }));
    const c = await h.play('I wait.');
    expect(value('time')).toBeUndefined();
    expect(c.final?.meta.recordGaps).toMatchObject({ world: ['alarm'] });
    quiet();
    h.script.narrator.push(round('Q2.', { briefs: {}, world: { time: 9, alarm: 8 } }));
    await h.play('I wait.');
    expect(narratorAsk()).toContain("Note: not applied from your last round block: time: must be a number; courage: there is no variable 'courage'.");
    expect(narratorAsk()).toContain('"world" for alarm');
    quiet();
    h.script.narrator.push(round('Q3.', { briefs: {}, world: { time: 9, alarm: 8 } }));
    await h.play('I wait.');
    expect(narratorAsk()).not.toContain('not applied');
    expect(narratorAsk()).not.toContain('"world" for');
  });
});

describe('reading keys and numbers', () => {
  it('matchDef finds a key in another shape; a number may carry its unit or range, but not a clock time', () => {
    const defs = [world('time', { label: 'Hour of the day' }), world('days_left')];
    expect(matchDef(defs, 'Time (hours)')?.key).toBe('time');
    expect(matchDef(defs, 'hour of the day')?.key).toBe('time');
    expect(matchDef(defs, 'Days left')?.key).toBe('days_left');
    expect(matchDef(defs, 'weather')).toBeUndefined();
    expect([coerce(defs[0], '9/24').value, coerce(defs[0], '10 hours').value]).toEqual([9, 10]);
    expect(coerce(defs[0], '10:15').ok).toBe(false);
  });
});
