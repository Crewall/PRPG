import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { registerHttpRoutes } from '../src/api/http.ts';
import { mindsHarness, round } from './fixtures/minds.ts';
import type { MindsHarness } from './fixtures/minds.ts';

// The story's style and rules for the narrator (docs/10 §8.5): one default in Settings, a story's own text over it.

describe('style and rules', () => {
  let h: MindsHarness;
  let server: FastifyInstance;
  beforeEach(async () => {
    h = mindsHarness();
    server = Fastify();
    await registerHttpRoutes(server, h.app);
    await h.opening();
  });
  afterEach(async () => {
    await server.close();
    h.close();
  });

  const setDefault = (guidelines: string) => server.inject({ method: 'PUT', url: '/api/settings/style', payload: { guidelines } });
  const setOwn = (guidelines: string | null) => server.inject({ method: 'PATCH', url: `/api/stories/${h.storyId}`, payload: { settings: { guidelines } } });
  /** Plays a round and returns the narrator's request. */
  const play = async () => {
    h.script.characters.Marta = [JSON.stringify({ pass: true })];
    h.script.characters.Tom = [JSON.stringify({ pass: true })];
    h.script.narrator.push(round('Rain.', { briefs: {} }));
    const c = await h.play('I wait.');
    expect(c.errors).toEqual([]);
    const req = h.requests('narrator').at(-1)!;
    return { system: req.system, last: req.messages.at(-1)!.content };
  };

  it('says nothing about style and rules when none are set', async () => {
    const { system, last } = await play();
    expect(system).not.toContain('Style and rules of this story');
    expect(system).not.toContain('{{');
    expect(last).not.toContain('style and rules');
  });

  it('follows the default from Settings, also when it changes later', async () => {
    await setDefault('Third person, past tense.');
    let req = await play();
    expect(req.system).toContain('## Style and rules of this story');
    expect(req.system).toContain('Third person, past tense.');
    expect(req.last).toContain('Keep to the style and rules of this story');
    await setDefault('Dry humour.');
    req = await play();
    expect(req.system).toContain('Dry humour.');
    expect(req.system).not.toContain('Third person, past tense.');
  });

  it("uses the story's own text instead of the default, an empty one included, until it goes back", async () => {
    await setDefault('Third person, past tense.');
    expect((await setOwn('Magic always has a price: {{premise}} $&.')).statusCode).toBe(200);
    let req = await play();
    expect(req.system).toContain('Magic always has a price: {{premise}} $&.');
    expect(req.system).not.toContain('Third person, past tense.');
    await setOwn('');
    req = await play();
    expect(req.system).not.toContain('Style and rules of this story');
    await setOwn(null);
    req = await play();
    expect(req.system).toContain('Third person, past tense.');
  });

  it('reaches a customised narrator prompt that has no place for it', async () => {
    h.app.settingsService.update({ prompts: { 'minds-narrator': 'You are the **Narrator** of my story. {{premise}}' } });
    await setDefault('Dry humour.');
    const { system } = await play();
    expect(system.startsWith('You are the **Narrator** of my story.')).toBe(true);
    expect(system).toContain('Dry humour.');
  });

  it('is for the narrator only', async () => {
    await setDefault('The butler did it.');
    await play();
    const others = h.seen.filter((s) => s.agent !== 'narrator').map((s) => JSON.stringify(s.req));
    expect(others.length).toBeGreaterThan(0);
    expect(others.some((x) => x.includes('The butler did it.'))).toBe(false);
  });

  it('secret notes: set when creating a story or later, read by the narrator only', async () => {
    const made = (await server.inject({ method: 'POST', url: '/api/stories', payload: { title: 'C', settings: { minds: { narratorNotes: 'The ledger is forged.' } } } })).json();
    expect(made.settings.minds).toMatchObject({ narratorNotes: 'The ledger is forged.', nameKnowledge: true });
    const { settings } = h.app.stories.getStory(h.storyId)!;
    await server.inject({ method: 'PATCH', url: `/api/stories/${h.storyId}`, payload: { settings: { minds: { ...settings.minds, narratorNotes: 'Tom is the informant.' } } } });
    h.seen.length = 0;
    expect((await play()).system).toContain('Tom is the informant.');
    const others = h.seen.filter((s) => s.agent !== 'narrator');
    expect(others.length).toBeGreaterThan(0);
    expect(others.some((s) => JSON.stringify(s.req).includes('Tom is the informant.'))).toBe(false);
  });

  it('the default is saved without touching verbosity or tone, and a new story can bring its own text', async () => {
    await server.inject({ method: 'PUT', url: '/api/settings/style', payload: { tone: 'grim' } });
    await setDefault('  Dry humour.  ');
    const style = (await server.inject({ method: 'GET', url: '/api/settings/style' })).json();
    expect(style).toMatchObject({ guidelines: 'Dry humour.', tone: 'grim' });
    const plain = (await server.inject({ method: 'POST', url: '/api/stories', payload: { title: 'A' } })).json();
    expect(plain.settings.guidelines).toBeNull();
    const own = (await server.inject({ method: 'POST', url: '/api/stories', payload: { title: 'B', settings: { guidelines: 'No magic.' } } })).json();
    expect(own.settings.guidelines).toBe('No magic.');
  });
});
