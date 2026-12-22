import { describe, it, expect, afterEach } from 'vitest';
import { mindsHarness, round, fail } from './fixtures/minds.ts';
import type { MindsHarness } from './fixtures/minds.ts';
import { inProse, parseSaid, sameWords } from '../src/minds/said.ts';
import { normalizePlace, parseRoll } from '../src/minds/presence.ts';
import type { RunOptions } from '../src/orchestrator/turnPipeline.ts';

// The roll call (docs/10 §5.1g), who acts (§5.1h), and the storyteller making one scene of what everyone brings,
// where everyone remembers what the prose says (§5.2), with a check for what the block left out (§5.3).

describe('roll call, reasons to act, and one scene', () => {
  let h: MindsHarness;
  afterEach(() => h.close());
  const marta = () => h.idOf('Marta');
  const tom = () => h.idOf('Tom');
  const start = async () => {
    h = mindsHarness();
    await h.opening();
  };
  const both = (): RunOptions => ({ force: [marta(), tom()] });
  const reply = (m: object, t: object = { pass: true }) => {
    h.script.characters['Marta'] = [JSON.stringify(m)];
    h.script.characters['Tom'] = [JSON.stringify(t)];
  };
  const pending = (oid: string) => h.app.threads.pending(h.sessionOf(oid)).map((m) => m.content);
  const here = () => h.app.stories.getScene(h.app.stories.getStory(h.storyId)!.currentSceneId!)!.activeNpcIds;
  const meta = () => h.app.stories.lastTurn(h.storyId)!.meta as Record<string, any>;
  const ask = (who: string) => h.requests(who).at(-1)!.messages.at(-1)!.content;
  const ROLL = { '#marta': { place: 'here', awareness: 'awake', state: 'same' }, '#tom': { place: 'here', awareness: 'awake', state: 'same' } };

  it('the player goes elsewhere: the roll call takes effect the same round; who is nearby or away is not asked', async () => {
    await start();
    reply({ say: 'Mind the stairs.', state: 'Tired.' }, { say: '' });
    h.script.narrator.push(
      round('You climb to the attic. "Mind the stairs," Marta calls. Tom slips out of the back door.', {
        briefs: { '#marta': '#kael climbs to the attic.', '#tom': 'You slip out.' },
        said: [{ who: '#marta', to: '#kael', text: 'Mind the stairs.' }],
        scene: { break: true, title: 'The attic', location: 'attic' },
        roll: { '#marta': { place: 'nearby', where: 'at the counter downstairs', awareness: 'awake', state: 'same' }, '#tom': { place: 'away', where: 'in the stables', state: 'Out of breath.' } },
        world: { alarm: 0 },
      }),
    );
    await h.play('I climb to the attic.', both());
    expect(here()).toEqual([]);
    expect(h.app.sheets.get(marta())).toMatchObject({ nearby: true, whereabouts: 'at the counter downstairs', state: 'Tired.' }); // "same" keeps what she said of herself
    expect(h.app.sheets.get(tom())).toMatchObject({ nearby: false, whereabouts: 'in the stables', state: 'Out of breath.' });
    expect(pending(marta()).at(-1)).toContain('You are no longer in the room with the others: you are nearby (at the counter downstairs).');
    expect(pending(tom()).at(-1)).toContain('You are no longer with the others (in the stables).');
    expect(meta().left).toEqual([marta(), tom()]);
    expect(meta().recordGaps).toBeUndefined();
    expect(h.requests('record')).toHaveLength(1); // the opening's; nothing was missing here

    // Alone in the attic: no character is called, and the narrator is told where they are.
    const calls = h.requests('character:Marta').length + h.requests('character:Tom').length;
    h.script.narrator.push(round('Dust.', { roll: { '#marta': { place: 'nearby', hears: false } }, world: { alarm: 0 } }));
    await h.play('"What a mess." I open a crate.');
    expect(h.requests('character:Marta').length + h.requests('character:Tom').length).toBe(calls);
    expect(ask('narrator')).toMatch(/Nearby, not in the room[^\n]*\n- #marta \(Marta[^\n]*Where: at the counter downstairs\./);
    expect(ask('narrator')).toContain('Elsewhere (bring one back only when the story does): #tom (Tom, in the stables)');
    expect(pending(marta())).toHaveLength(1); // she heard nothing of it
    expect(h.app.sheets.get(marta())!.whereabouts).toBe('at the counter downstairs'); // no news: she is where she was

    // Called out to by name: she answers from where she is, and comes in.
    h.script.characters['Marta'] = [JSON.stringify({ say: 'Coming!', intent: 'climb the stairs' })];
    h.script.narrator.push(round('"Coming!" Marta appears in the hatch.', { briefs: { '#marta': 'You climb into the attic.' }, said: [{ who: '#marta', to: '#kael', text: 'Coming!' }], roll: { '#marta': { place: 'here' } }, world: { alarm: 0 } }));
    await h.play('"Marta! Bring a lamp!"');
    expect(meta().gate.called).toEqual([marta()]);
    expect(ask('character:Marta')).toContain("You are nearby, at the counter downstairs: not in the room with the others, who can't see you.");
    expect(here()).toEqual([marta()]);
    expect(pending(marta()).at(-1)).toContain('You have come in: you are with the others now, at attic.');
    expect(h.app.sheets.get(marta())).toMatchObject({ nearby: false, whereabouts: '' });
  });

  it('someone nearby overhears only when the narrator says so; rewinding brings places back', async () => {
    await start();
    reply({ say: '' });
    h.script.narrator.push(round('Tom steps out.', { said: [], roll: { ...ROLL, '#tom': { place: 'nearby', where: 'behind the door' } }, world: { alarm: 0 } }));
    await h.play('I nod.', both());
    h.script.characters['Marta'] = [JSON.stringify({ say: 'He is a thief.', to: '#kael' })];
    h.script.narrator.push(round('"He is a thief," she says.', { said: [{ who: '#marta', to: '#kael', text: 'He is a thief.' }], roll: { '#marta': { place: 'here' }, '#tom': { place: 'nearby', hears: true } }, world: { alarm: 0 } }));
    await h.play('"Who is he, Marta?"');
    expect(pending(tom()).at(-1)).toContain('- #marta Marta (to #kael): "He is a thief."');
    expect(pending(tom()).at(-1)).toContain('- #kael Kael (to #marta): "Who is he, Marta?"');
    await h.app.pipeline.rewind(h.storyId);
    expect(h.app.sheets.get(tom())!.nearby).toBe(true);
    await h.app.pipeline.rewind(h.storyId);
    expect(h.app.sheets.get(tom())).toMatchObject({ nearby: false, whereabouts: '' });
    expect(here()).toEqual([marta(), tom()]);
  });

  it('what the block left out is read from the prose; the characters’ own leaving and sleeping stand when that fails', async () => {
    await start();
    reply({ say: 'Good night.', leave: 'up to bed', sleep: true }, { say: '', leave: 'to the stables' });
    h.script.record = [JSON.stringify({ roll: { '#marta': { place: 'away', where: 'in her room', awareness: 'asleep' }, '#kael': { place: 'away' } }, said: [{ who: '#marta', text: 'Night, then.' }], world: { alarm: 2, health: 0 } })];
    h.script.narrator.push(round('"Night, then." Marta goes up. Tom follows her out.', { briefs: {} }));
    await h.play('I yawn.', both());
    const q = h.requests('record').at(-1)!.messages[0].content;
    expect(q).toContain('"roll" for: #marta, #tom; "said": every line of dialogue in the prose; "world" for: alarm');
    expect(q).toContain('wanted to leave: up to bed; wanted to go to sleep');
    expect(here()).toEqual([]);
    expect(h.app.sheets.get(marta())).toMatchObject({ awareness: 'asleep', whereabouts: 'in her room' });
    expect(h.app.sheets.get(tom())).toMatchObject({ awareness: 'awake', nearby: false, whereabouts: 'to the stables' }); // still unrecorded: what he set out to do
    expect(h.app.variables.getValue(h.storyId, 'alarm', 'world')).toBe(2);
    expect(meta().said).toEqual([{ from: marta(), say: 'Night, then.' }]);

    // The check itself failing breaks nothing.
    h.script.record = [fail('light model down')];
    h.script.narrator.push(round('Silence.', { briefs: {} }));
    const c = await h.play('I wait.');
    expect(c.errors).toEqual([]);
    expect(ask('narrator')).toContain('Note: your last round block left out "roll" for #marta, #tom and "said" and "world" for alarm. Give them every round.');
  });

  it('everyone remembers what was really said: shortened, dropped, or put in someone’s mouth by the narrator', async () => {
    await start();
    reply(
      { say: 'Rooms are two silver a night, in advance, and no questions.', to: '#kael', want: 'his money, no trouble', keep: 'no questions' },
      { say: 'I would not stay here if I were you.', to: '#kael' },
    );
    h.script.narrator.push(
      round('"Two silver," Marta says. "And no questions." Tom says nothing.', {
        briefs: {},
        said: [{ who: '#marta', to: '#kael', text: 'Two silver.' }, { who: '#marta', to: '#kael', text: 'And no questions.' }, { who: '#tom', text: 'Words nobody wrote.' }, { who: '#kael', text: 'Never the player.' }],
        roll: ROLL,
        world: { alarm: 0 },
      }),
    );
    await h.play('"A room."', both());
    // The narrator saw it as material, with a weight for each.
    const nar = ask('narrator');
    expect(nar).toContain('  Wants: his money, no trouble\n  Must stay word for word: "no questions"\n  Weight: close to the centre');
    expect(nar).toContain('Write one scene for the player, not a paragraph per character');
    expect(meta().said).toEqual([{ from: marta(), to: '#kael', say: 'Two silver. And no questions.' }]);
    expect(pending(marta()).at(-1)).toContain('What you actually said: "Two silver. And no questions."');
    expect(pending(tom()).at(-1)).toContain('What you meant to say went unsaid: "I would not stay here if I were you."');
    expect(pending(tom()).at(-1)).toContain('- #marta Marta (to #kael): "Two silver." … "And no questions."');

    // Next round: a line the narrator gave to someone who didn't act; the marked line lost.
    h.script.characters['Marta'] = [JSON.stringify({ say: 'I swear it on my mother.', keep: 'I swear it on my mother.' })];
    h.script.narrator.push(round('Marta nods. "Ha," says Tom.', { said: [{ who: '#tom', text: 'Ha' }], roll: ROLL, world: { alarm: 0 } }));
    await h.play('"Is that a promise, Marta?"');
    expect(pending(tom()).at(-1)).toContain('You said: "Ha"');
    expect(h.app.threads.pending(h.narratorSession()).map((m) => m.content).join('\n')).toContain('#marta\'s line "I swear it on my mother." was to stay word for word');
  });

  it('a pass: no words, no paragraph owed, but its thoughts count; and it is not asked again just for having been there', async () => {
    await start();
    reply({ say: 'Evening.', to: '#kael' }, { pass: true, say: 'ignored', remember: [{ kind: 'note', importance: 5, text: 'He has a sword.', tags: ['sword'] }] });
    h.script.narrator.push(round('"Evening," says Marta.', { said: [{ who: '#marta', to: '#kael', text: 'Evening.' }], roll: ROLL, world: { alarm: 0 } }));
    await h.play('I sit down.', both());
    expect(meta().declarations.find((d: { objectId: string }) => d.objectId === tom()).status).toBe('passed');
    expect(ask('narrator')).toMatch(/Also here, not involved[^\n]*\n- #tom \(Tom/);
    expect(h.app.thoughts.list(h.storyId, tom()).map((t) => t.text)).toEqual(['He has a sword.']);

    reply({ say: '' });
    h.script.narrator.push(round('A pause.', { said: [], roll: ROLL, world: { alarm: 0 } }));
    await h.play('I look around.');
    expect(meta().gate).toMatchObject({ called: [marta()], reasons: { [marta()]: 'talking with the player' } }); // she spoke to the player
  });

  it('a reason to act: spoken to by another character, or a goal the player touches', async () => {
    await start();
    reply({ say: 'Tom, fetch wood.', to: '#tom', remember: [{ kind: 'agenda', importance: 7, text: 'Keep the ledger hidden.', tags: ['ledger', '#kael'] }] });
    h.script.narrator.push(round('"Tom, fetch wood," says Marta.', { said: [{ who: '#marta', to: '#tom', text: 'Tom, fetch wood.' }], roll: ROLL, world: { alarm: 0 } }));
    await h.play('I sit down.', both());
    for (const [input, name, reason] of [['I warm my hands.', 'Tom', 'spoken to last round'], ['I leaf through the ledger.', 'Marta', 'a goal of theirs is touched']]) {
      reply({ say: '' }, { say: '' });
      h.script.narrator.push(round('Quiet.', { said: [], roll: ROLL, world: { alarm: 0 } }));
      await h.play(input);
      expect(meta().gate.reasons).toEqual({ [h.idOf(name)]: reason });
    }
  });

  it('a roll call that ignores what someone set out to do is brought up with the narrator', async () => {
    await start();
    reply({ say: '', leave: 'to the kitchen' }, { say: '', sleep: true });
    h.script.narrator.push(round('Nothing moves.', { said: [], roll: ROLL, world: { alarm: 0 } }));
    await h.play('I wait.', both());
    expect(here()).toEqual([marta(), tom()]); // the narrator decides
    const note = h.app.threads.pending(h.narratorSession()).map((m) => m.content).join('\n');
    expect(note).toContain('#marta set out to leave (to the kitchen), but your roll call kept them here.');
    expect(note).toContain('#tom lay down to sleep, but your roll call has them awake.');
  });
});

describe('reading a roll call and spoken lines', () => {
  it('places, awareness and "same" are read leniently', () => {
    expect(['here', 'Present', 'next room', 'left', 'gone to bed', 'dancing'].map(normalizePlace)).toEqual(['here', 'here', 'nearby', 'away', 'away', undefined]);
    expect(parseRoll([{ who: '#a', place: 'here', state: 'Same.' }])).toEqual({ '#a': { place: 'here' } });
    expect(parseRoll({ '#a': 'away', '#b': { place: 'nearby', where: 'in the yard', awareness: 'sleeping', hears: true } })).toEqual({ '#a': { place: 'away' }, '#b': { place: 'nearby', where: 'in the yard', awareness: 'asleep', hears: true } });
    expect(parseRoll('x')).toEqual({});
  });
  it('a line counts when its words are in the prose, also split up by narration', () => {
    const prose = 'She shrugs. “Two silver,” she says, “in advance.” Tom’s cup falls.';
    expect(inProse('Two silver, in advance.', prose)).toBe(true);
    expect(inProse('Three gold, by noon.', prose)).toBe(false);
    expect(sameWords('No, questions!', 'no questions')).toBe(true);
    expect(parseSaid([{ by: '#a', line: '"Hi."' }, { who: '#a' }, 'x'])).toEqual([{ from: '#a', say: 'Hi.' }]);
    expect(parseSaid(undefined)).toBeUndefined();
  });
});
