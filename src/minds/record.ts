import type { Story, Turn } from '../domain.ts';
import { MindAgent } from '../agents/mindAgent.ts';
import { renderPrompt } from '../agents/prompts.ts';
import { logger } from '../util/logger.ts';
import { worldNow } from './builders.ts';
import type { Declaration } from './builders.ts';
import { matchDef } from './variables.ts';
import type { RoundBlock } from './contracts.ts';
import type { RoundDeps } from './round.ts';

// The record check (docs/10 §5.3). A narrator busy with the prose forgets parts of the round block, and what it
// forgets used to go stale: who left, who fell asleep, a world variable. When something required is missing, one
// light call reads the prose and fills in only that. Nothing missing: no call.

export interface RecordGaps {
  /** Object ids with no entry in the roll call. */
  roll: string[];
  /** World variable keys with no stated value. */
  world: string[];
  /** Dialogue in the prose, but no "said". */
  said: boolean;
}

export interface GapInput {
  /** Characters in the scene or nearby as the round began. */
  who: string[];
  declarations: Declaration[];
  prose: string;
  /** A block key ("#marta") as an object id. */
  resolve: (key: string) => string | undefined;
}

export function gapsOf(deps: RoundDeps, storyId: string, block: RoundBlock, input: GapInput): RecordGaps {
  const covered = new Set([...Object.entries(block.roll).filter(([, e]) => e.place || (e.awareness && e.awareness !== 'awake')).map(([k]) => k), ...block.cast.exit].map(input.resolve));
  const defs = deps.variables.listDefs(storyId);
  const world = defs.filter((d) => d.scope === 'world' && d.changedBy.includes('narrator'));
  const stated = new Set([...Object.keys(block.world), ...block.vars.map((v) => v.key)].map((k) => matchDef(world, k)?.key));
  return {
    roll: input.who.filter((oid) => !covered.has(oid)),
    world: world.map((d) => d.key).filter((k) => !stated.has(k)),
    said: block.said === undefined && (input.declarations.some((d) => d.say?.trim()) || /[“"«„][^”"»]{2,}/.test(input.prose)),
  };
}

export const hasGaps = (g: RecordGaps) => g.roll.length > 0 || g.world.length > 0 || g.said;

/** The block with its gaps filled from the prose; the block as it is when the check fails. */
export async function fillGaps(deps: RoundDeps, story: Story, turn: Turn, block: RoundBlock, gaps: RecordGaps, input: GapInput, signal: AbortSignal): Promise<RoundBlock> {
  const storyId = story.id;
  const handle = (oid: string) => `#${deps.memory.getObject(oid)?.handle ?? '?'}`;
  const byId = new Map(input.declarations.map((d) => [d.objectId, d]));
  const people = input.who.map((oid) => {
    const sheet = deps.sheets.get(oid);
    const d = byId.get(oid);
    const bits = [
      sheet?.nearby ? `was nearby${sheet.whereabouts ? ` (${sheet.whereabouts})` : ''}` : 'was in the scene',
      sheet && sheet.awareness !== 'awake' ? sheet.awareness : '',
      sheet?.state ? `state: "${sheet.state}"` : '',
      d?.say?.trim() ? `wanted to say: "${d.say.trim()}"` : '',
      d?.intent?.trim() ? `tried: ${d.intent.trim()}` : '',
      d?.leave ? `wanted to leave: ${d.leave}` : '',
      d?.sleep ? 'wanted to go to sleep' : '',
    ].filter(Boolean);
    return `- ${handle(oid)} (${deps.memory.getObject(oid)?.name ?? '?'}): ${bits.join('; ')}`;
  });
  const player = deps.sheets.player(storyId);
  const asks = [
    gaps.roll.length ? `"roll" for: ${gaps.roll.map(handle).join(', ')}` : '',
    gaps.said ? '"said": every line of dialogue in the prose' : '',
    gaps.world.length ? `"world" for: ${gaps.world.join(', ')}` : '',
  ].filter(Boolean);
  const user = [
    `The prose of this round:\n${input.prose}`,
    `People:\n${people.join('\n') || '(none)'}${player ? `\n- ${handle(player.objectId)} (${deps.memory.getObject(player.objectId)?.name ?? '?'}): the player's character ("you" in the prose)` : ''}`,
    ...(gaps.world.length ? [`World variables:\n${worldNow(deps, storyId).join('\n')}\nThis round took ${block.minutes ?? 'a few'} in-story minutes.`] : []),
    `Missing from the record: ${asks.join('; ')}.\nReply with those fields as JSON.`,
  ].join('\n\n');
  try {
    const bound = deps.registry.getForRole('distributor', story.settings.roles.distributor);
    const session = deps.agents.ensureSession(storyId, 'distributor', bound.name);
    const agent = new MindAgent({ session, bound, threadLog: deps.threadLog, storyId });
    const found = await agent.distribute({ system: renderPrompt('minds-record', {}), messages: [{ role: 'user', content: user }] }, { turnId: turn.id, signal });
    const wanted = new Set(gaps.roll);
    const defs = deps.variables.listDefs(storyId);
    return {
      ...block,
      roll: { ...Object.fromEntries(Object.entries(found.roll).filter(([k]) => wanted.has(input.resolve(k) ?? ''))), ...block.roll },
      world: { ...Object.fromEntries(Object.entries(found.world).filter(([k]) => gaps.world.includes(matchDef(defs, k)?.key ?? ''))), ...block.world },
      ...(gaps.said && found.said ? { said: found.said } : {}),
    };
  } catch (err) {
    if (signal.aborted) throw err;
    logger.warn('record check failed — the round block stands as it is', { storyId, err: (err as Error).message });
    return block;
  }
}
