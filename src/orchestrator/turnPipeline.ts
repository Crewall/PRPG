import { StoryLocks } from './locks.ts';
import type { ContextBuilder, NpcReplyForWeave, ResolutionForWeave } from './contextBuilder.ts';
import { Adjudicator } from '../agents/adjudicator.ts';
import { clampChance, outcomeFromRoll, OUTCOME_GUIDANCE } from './resolution.ts';
import type { ActionResolution } from './resolution.ts';
import { searchFacts, renderRetrieval } from '../memory/retrieval.ts';
import { renderObjectView } from '../memory/model.ts';
import type { StoryStore } from '../db/stores/storyStore.ts';
import type { AgentStore } from '../db/stores/agentStore.ts';
import type { ThreadLog } from '../db/stores/threadLog.ts';
import type { JobStore } from '../db/stores/jobStore.ts';
import type { MemoryStore } from '../db/stores/memoryStore.ts';
import type { SummaryStore } from '../db/stores/summaryStore.ts';
import type { SnapshotStore } from '../db/stores/snapshotStore.ts';
import type { LlmRegistry } from '../llm/registry.ts';
import type { EventBus } from '../util/events.ts';
import { Storyteller } from '../agents/storyteller.ts';
import { ContextPlanner } from '../agents/contextPlanner.ts';
import type { ContextPlan } from '../agents/contextPlanner.ts';
import { NpcAgent } from '../agents/npcAgent.ts';
import type { NpcReply } from '../agents/npcAgent.ts';
import { estimateTokens } from '../util/tokens.ts';
import { DEFAULT_TURN_MINUTES } from '../util/gameClock.ts';
import { logger } from '../util/logger.ts';
import { parseDirectives } from './directives.ts';
import type { Directive } from './directives.ts';
import { breakScene } from './scenes.ts';
import { resolveNpc, npcEnter, npcExit } from './npc.ts';
import type { NpcServiceDeps } from './npc.ts';
import { runNpcRound } from './npcRound.ts';
import type { NpcRoundOutcome } from './npcRound.ts';
import { truncateToTokens } from './contextBuilder.ts';
import type { NpcProfileStore } from '../db/stores/npcProfileStore.ts';
import type { Story, Turn } from '../domain.ts';
import type { Db } from '../db/db.ts';
import type { SheetStore, ThoughtStore, VariableStore, NameStore, TieStore, MetStore } from '../db/stores/mindsStore.ts';
import type { ThreadStore } from '../db/stores/threadStore.ts';
import type { BranchStore } from '../db/stores/branchStore.ts';
import { takeRecord } from '../minds/history.ts';
import { runMindsRound } from '../minds/round.ts';
import { runDialogueExchange } from '../minds/dialogue.ts';
import type { PendingReview, ReplayInput, RoundDeps } from '../minds/round.ts';
import { readRoundBlock, splitNarratorReply } from '../minds/contracts.ts';
import { NO_DIRECTION } from '../minds/director.ts';
import type { DirectionResult } from '../minds/director.ts';

// What the pipeline emits as a turn progresses. The WS layer implements this to
// forward events to the client; tests implement it to collect events.
export interface TurnEmitter {
  accepted(turnId: string): void;
  status(text: string): void;
  delta(text: string): void;
  final(turn: Turn): void;
  rejected(turnId: string, reason: string): void;
  error(turnId: string, message: string): void;
}

export interface PipelineDeps {
  stories: StoryStore;
  agents: AgentStore;
  threadLog: ThreadLog;
  jobs: JobStore;
  memory: MemoryStore;
  summaries: SummaryStore;
  snapshots: SnapshotStore;
  branches: BranchStore;
  npcProfiles: NpcProfileStore;
  registry: LlmRegistry;
  contexts: ContextBuilder;
  events: EventBus;
  /** Dice source for adjudicated actions — injectable for deterministic tests. */
  rng?: () => number;
  // Minds engine (docs/10).
  db: Db;
  sheets: SheetStore;
  variables: VariableStore;
  thoughts: ThoughtStore;
  names: NameStore;
  ties: TieStore;
  met: MetStore;
  threads: ThreadStore;
  verbosityOverride?: () => Record<string, string>;
  /** The default style and rules for the narrator (Settings; docs/10 §8.5). */
  guidelinesDefault?: () => string;
}

export interface RunOptions {
  /** Minds engine: characters the user forces to act this round. */
  force?: string[];
  /** Minds engine: characters the user gives the floor this round (the sole focus, docs/10 §5.1e). */
  floor?: string[];
  /** Minds engine: replay the round with the narrator's prose edited (docs/10 §10a). Internal. */
  replay?: ReplayInput;
  /** Minds engine, dialogue mode: talk directly with this character (one exchange, nobody else called). */
  dialogue?: { partner: string };
  /**
   * Minds engine: the client asks to review the reply before it is applied (docs/10 §10c; sent in advanced mode).
   * It takes effect only with the story's `minds.reviewReplies` on, and never for a dialogue exchange.
   */
  review?: boolean;
}

/** The turn the client meant to act on is no longer the story's last one. */
/** An emitter that discards everything (a replayed round has no live listener). */
const nullEmitter = (): TurnEmitter => ({ accepted: () => {}, status: () => {}, delta: () => {}, final: () => {}, rejected: () => {}, error: () => {} });

export class StaleTurnError extends Error {
  constructor() {
    super('the story changed since this page showed it — reload to see its latest message');
    this.name = 'StaleTurnError';
  }
}

export interface RewindResult {
  turnId: string;
  playerInput: string;
  /** false = no snapshot existed (pre-feature turn); only the turn+messages were dropped. */
  restored: boolean;
}

interface ConsultOutcome {
  name: string;
  objectId?: string;
  reply?: NpcReply;
  error?: string;
}

export class TurnPipeline {
  private readonly deps: PipelineDeps;
  private readonly locks = new StoryLocks();
  private readonly aborters = new Map<string, AbortController>();

  constructor(deps: PipelineDeps) {
    this.deps = deps;
  }

  private npcDeps(): NpcServiceDeps {
    return { stories: this.deps.stories, agents: this.deps.agents, memory: this.deps.memory, jobs: this.deps.jobs, registry: this.deps.registry, events: this.deps.events, npcProfiles: this.deps.npcProfiles };
  }

  /** Cancel the in-flight turn for a story, if any. */
  cancel(storyId: string): void {
    this.aborters.get(storyId)?.abort(new Error('cancelled by user'));
  }

  /** Manual scene break (from the UI "new scene" control). */
  newScene(storyId: string, opts: { title?: string } = {}): void {
    breakScene({ stories: this.deps.stories, jobs: this.deps.jobs, events: this.deps.events }, storyId, opts);
  }

  /**
   * Feature 1: delete the latest exchange and hand the player their prompt
   * back for editing. Halts any in-flight generation for the story first, then
   * (under the story lock, so the halt has settled) restores the pre-turn
   * snapshot — summaries, memory, scenes, sessions, transcript — and deletes
   * the turn. Throws when the story has no turns.
   */
  async rewind(storyId: string, opts: { expectTurnId?: string; action?: 'rewind' | 'remove' } = {}): Promise<RewindResult> {
    this.cancel(storyId); // halt any ongoing response; its turn becomes the one we delete
    return this.locks.withStory(storyId, async () => {
      const { stories, events, snapshots } = this.deps;
      if (!stories.getStory(storyId)) throw new Error(`story '${storyId}' not found`);
      const last = stories.lastTurn(storyId);
      if (!last) throw new Error('nothing to rewind — the story has no turns yet');
      // The client says which turn it means to remove. If the story moved on (or that turn is already gone),
      // refuse rather than silently undoing an earlier, good turn.
      if (opts.expectTurnId && last.id !== opts.expectTurnId) throw new StaleTurnError();
      // A complete exchange can be brought back once (docs/10 §10a); a failed attempt has nothing worth keeping.
      if (last.status === 'complete') {
        const remove = opts.action === 'remove';
        snapshots.saveUndo(storyId, { action: remove ? 'remove' : 'rewind', label: remove ? 'Restore the removed exchange' : 'Restore the exchange you took back', fromIndex: last.index });
      }
      const restored = this.undoTurn(storyId, last.id);
      events.emit({ t: 'story.rewound', storyId, turnId: last.id, playerInput: last.playerInput });
      return { turnId: last.id, playerInput: last.playerInput, restored };
    });
  }

  /**
   * Regenerate (Retry): undo a turn — by default the story's last one — and run it once more with the same input
   * and options. An earlier turn takes every later turn with it (the story is restored to just before it); the
   * earlier attempt is lost (to keep it, branch first: `branch` below). `expectTurnId` is the story's last turn as the
   * client knows it: if the story moved on since, nothing is undone.
   */
  async retry(storyId: string, out: TurnEmitter, opts: { turnId?: string; expectTurnId?: string; review?: boolean } = {}): Promise<Turn | undefined> {
    this.cancel(storyId);
    return this.locks.withStory(storyId, async () => {
      const { stories, snapshots } = this.deps;
      const last = stories.lastTurn(storyId);
      if (!last) return void out.error('', 'nothing to retry — the story has no turns yet'), undefined;
      if (opts.expectTurnId && last.id !== opts.expectTurnId) return void out.error('', new StaleTurnError().message), undefined;
      const target = opts.turnId ? stories.getTurn(opts.turnId) : last;
      if (!target || target.storyId !== storyId) return void out.error('', 'that message is no longer in the story — reload'), undefined;
      if (target.id !== last.id && !snapshots.has(target.id)) {
        return void out.error('', 'that reply is too far back to write again (only recent ones can be redone)'), undefined;
      }
      // What is about to be replaced can be brought back once (docs/10 §10a).
      const replaced = stories.recentTurns(storyId, 200).filter((t) => t.index >= target.index);
      if (replaced.some((t) => t.status === 'complete')) {
        const n = replaced.filter((t) => t.status === 'complete').length;
        snapshots.saveUndo(storyId, { action: 'regenerate', label: n > 1 ? `Bring back the ${n} replaced replies` : 'Bring back the previous reply', fromIndex: target.index });
      }
      const req = (target.meta.request ?? {}) as RunOptions;
      // Older dialogue turns kept no request: their partner is in the meta.
      const runOpts: RunOptions = {
        ...req,
        ...(!req.dialogue && target.meta.mode === 'dialogue' && typeof target.meta.partner === 'string' ? { dialogue: { partner: target.meta.partner } } : {}),
        ...(opts.review ? { review: true } : {}),
      };
      // The snapshot taken before `target` holds the state before it; later turns go with it.
      this.undoTurn(storyId, target.id);
      stories.deleteTurnsFrom(storyId, target.index);
      return this.runLocked(storyId, target.playerInput, out, runOpts);
    });
  }

  /**
   * Branch (docs/10 §10e): a separate copy of the story as it stood right after this turn. The original goes on as it
   * is; the copy shares nothing with it. No lock needed: the copy is made in one go, from what is saved.
   */
  branch(storyId: string, turnId: string): { id: string; title: string } | { error: string; status: number } {
    const { stories, snapshots, branches } = this.deps;
    const story = stories.getStory(storyId);
    const turn = stories.getTurn(turnId);
    if (!story || !turn || turn.storyId !== storyId) return { error: 'that message is no longer in the story — reload', status: 404 };
    if (story.settings.engine !== 'minds') return { error: 'only Minds stories can be branched', status: 409 };
    if (turn.status !== 'complete') return { error: 'this round isn\'t finished: accept or retry it first', status: 409 };
    const state = snapshots.stateAfter(storyId, turn.index);
    if (!state) return { error: 'this round is from before every round was saved, so the story can\'t be branched here', status: 409 };
    const title = `${story.title.replace(/ \(branch, round \d+\)$/, '')} (branch, round ${turn.index + 1})`;
    return { id: branches.branch(storyId, turn.index, state, title), title };
  }

  /** Undo one turn from its snapshot; without one (older stories), drop the turn and its transcript messages. */
  private undoTurn(storyId: string, turnId: string): boolean {
    const { stories, agents, snapshots } = this.deps;
    const restored = snapshots.restore(storyId, turnId);
    if (!restored) {
      stories.deleteTurn(turnId);
      agents.deleteMessagesForTurn(turnId);
    }
    return restored;
  }

  /**
   * A failed, cancelled or interrupted attempt at the end of the story never happened: undo it before a new
   * turn, so its input can't linger on screen while the AIs never saw it. (The client put that input back in
   * the box when the attempt failed; Retry re-sends it.) Called under the story lock.
   */
  private discardTrailingFailures(storyId: string): number {
    let n = 0;
    for (let last = this.deps.stories.lastTurn(storyId); last && last.status !== 'complete'; last = this.deps.stories.lastTurn(storyId)) {
      this.undoTurn(storyId, last.id);
      n++;
    }
    if (n) logger.info('discarded failed attempts before a new turn', { storyId, count: n });
    return n;
  }

  async run(storyId: string, playerInput: string, out: TurnEmitter, opts: RunOptions = {}): Promise<Turn | undefined> {
    return this.locks.withStory(storyId, () => {
      // A new message moves the story on: the last destructive action can no longer be reverted (docs/10 §10a).
      this.deps.snapshots.clearUndo(storyId);
      return this.runLocked(storyId, playerInput, out, opts);
    });
  }

  /**
   * ✎ on the last reply of a Minds story (docs/10 §10a): everyone learns the edited version. The turn is taken
   * back to its start and committed again with the same player input and the characters' replies byte-exact; the
   * narrator's reply becomes the edited prose with its round block revised to match. Revert brings back the
   * original. Returns undefined when the turn can't be replayed (then the edit is transcript-only).
   */
  async editReply(storyId: string, turnId: string, narration: string): Promise<Turn | undefined> {
    this.cancel(storyId);
    return this.locks.withStory(storyId, async () => {
      const { stories, snapshots, db } = this.deps;
      const story = stories.getStory(storyId);
      const last = stories.lastTurn(storyId);
      if (!story || story.settings.engine !== 'minds' || !last || last.id !== turnId || last.status !== 'complete') return undefined;
      if (last.meta.mode === 'dialogue' || !last.meta.block || !snapshots.has(last.id) || !narration.trim()) return undefined;
      // What the first run produced, read before the turn is taken back.
      const called = ((last.meta.gate as { called?: string[] } | undefined)?.called ?? []) as string[];
      const characterReplies = new Map<string, string>();
      for (const oid of called) {
        const row = db
          .prepare(
            `SELECT m.content AS content FROM agent_messages m JOIN agent_sessions s ON s.id = m.session_id
             WHERE s.story_id = ? AND s.role = 'character' AND s.npc_object_id = ? AND m.turn_id = ? AND m.role = 'assistant' ORDER BY m.rowid DESC LIMIT 1`,
          )
          .get<{ content: string }>(storyId, oid, last.id);
        if (row) characterReplies.set(oid, row.content);
      }
      const request = (last.meta.request ?? {}) as RunOptions;
      const replay: ReplayInput = {
        direction: (last.meta.direction as DirectionResult | undefined) ?? NO_DIRECTION,
        presentOrder: Array.isArray(last.meta.presentNpcIds) ? (last.meta.presentNpcIds as string[]) : undefined,
        characterReplies,
        editedProse: narration,
        originalBlock: last.meta.block,
      };
      snapshots.saveUndo(storyId, { action: 'edit-reply', label: 'Undo the edit (bring back the original reply)', fromIndex: last.index });
      this.undoTurn(storyId, last.id);
      return this.runLocked(storyId, last.playerInput, nullEmitter(), { ...request, replay });
    });
  }

  /**
   * Accept a reply waiting for review (docs/10 §10c). The round is taken back to its start and committed with the
   * outputs it already has — the characters' replies byte-exact, no character or narrator asked again. If the
   * player edited the reply (the turn's narration differs from what the narrator wrote), the edited prose goes in
   * and a light model revises the round block to match; otherwise the narrator's reply is used as it is.
   * Returns the committed turn (a new id), or undefined when `turnId` is not a reply waiting for review.
   */
  async acceptReply(storyId: string, turnId: string): Promise<Turn | undefined> {
    return this.locks.withStory(storyId, async () => {
      const { stories } = this.deps;
      const last = stories.lastTurn(storyId);
      if (!last || last.id !== turnId || last.status !== 'review') return undefined;
      const review = last.meta.review as PendingReview | undefined;
      if (!review) return undefined;
      const edited = !!last.narration.trim() && last.narration.trim() !== review.prose.trim();
      const replay: ReplayInput = {
        direction: review.direction ?? NO_DIRECTION,
        presentOrder: review.presentOrder,
        characterReplies: new Map(Object.entries(review.characterReplies ?? {})),
        editedProse: edited ? last.narration : review.prose,
        originalBlock: readRoundBlock(splitNarratorReply(review.narratorText).rawBlock)?.block,
        ...(edited ? {} : { narratorText: review.narratorText }),
      };
      const request = (last.meta.request ?? {}) as RunOptions;
      this.undoTurn(storyId, last.id);
      return this.runLocked(storyId, last.playerInput, nullEmitter(), { ...request, replay });
    });
  }

  /** Revert the last destructive action (docs/10 §10a). Returns what was undone, or undefined when nothing was saved. */
  async undo(storyId: string): Promise<{ action: string; label: string } | undefined> {
    this.cancel(storyId);
    return this.locks.withStory(storyId, async () => {
      const { snapshots, events } = this.deps;
      const info = snapshots.undoInfo(storyId);
      if (!info || !snapshots.applyUndo(storyId)) return undefined;
      events.emit({ t: 'story.undone', storyId, action: info.action });
      return { action: info.action, label: info.label };
    });
  }

  private roundDeps(): RoundDeps {
    const d = this.deps;
    return {
      db: d.db, stories: d.stories, memory: d.memory, sheets: d.sheets, variables: d.variables, thoughts: d.thoughts, names: d.names, ties: d.ties, met: d.met,
      agents: d.agents, threads: d.threads, registry: d.registry, threadLog: d.threadLog, jobs: d.jobs, events: d.events,
      verbosityOverride: d.verbosityOverride,
      guidelinesDefault: d.guidelinesDefault,
      rng: d.rng,
    };
  }

  private async runLocked(storyId: string, playerInput: string, out: TurnEmitter, opts: RunOptions = {}): Promise<Turn | undefined> {
    const { stories, agents, threadLog, jobs, registry, contexts } = this.deps;

    // Step 0 — preflight.
    const story = stories.getStory(storyId);
    if (!story) return void out.error('', `story '${storyId}' not found`), undefined;
    if (story.status !== 'active') return void out.error('', `story '${storyId}' is not active`), undefined;
    // A reply waiting for review must be accepted (or written again, or taken back) before the story moves on.
    if (stories.lastTurn(storyId)?.status === 'review') return void out.error('', 'accept the last reply first (or ↻ write it again)'), undefined;

    // Step 1 — backup (feature 1a): capture everything mutable BEFORE this turn
    // writes anything, so a rewind can restore the exact pre-message state.
    this.discardTrailingFailures(storyId);
    const turn = stories.appendTurn({ storyId, playerInput, status: 'streaming' });
    this.deps.snapshots.capture(storyId, turn.id, turn.index);
    // What was asked, so Retry can ask it again.
    if (opts.dialogue || opts.force?.length || opts.floor?.length) {
      stories.updateTurn(turn.id, {
        meta: { request: { ...(opts.dialogue ? { dialogue: opts.dialogue } : {}), ...(opts.force?.length ? { force: opts.force } : {}), ...(opts.floor?.length ? { floor: opts.floor } : {}) } },
      });
    }
    out.accepted(turn.id);

    const aborter = new AbortController();
    this.aborters.set(storyId, aborter);
    const t0 = Date.now();
    // Which agent/model is at work — so a failure can say WHO failed and how.
    let stage = 'setup';

    try {
      // Minds engine (docs/10): its own round — characters declare, the narrator
      // writes, one commit. Same lock, snapshot, cancel and error handling.
      if (story.settings.engine === 'minds') {
        const finalTurn = opts.dialogue
          ? await runDialogueExchange(this.roundDeps(), story, turn, playerInput, out, { signal: aborter.signal, partner: opts.dialogue.partner, setStage: (s) => (stage = s) })
          : await runMindsRound(this.roundDeps(), story, turn, playerInput, out, {
              signal: aborter.signal,
              force: opts.force,
              floor: opts.floor,
              replay: opts.replay,
              review: !!opts.review && story.settings.minds.reviewReplies,
              setStage: (s) => (stage = s),
            });
        // The round's record (docs/10 §10d): every value as it now stands, for looking back.
        if (finalTurn.status === 'complete') stories.updateTurn(turn.id, { meta: { record: takeRecord(this.roundDeps(), storyId) } });
        out.final(finalTurn);
        return finalTurn;
      }

      // NPC Story Mode (docs/09): NPCs act FIRST — every present NPC the
      // mechanical gate lets through replies (parallel) with what it says and
      // intends, then ONE storyteller pass weaves the round. The structured
      // memory pipeline (planner, retrieval, scribe_memory) is bypassed.
      const npcMode = story.settings.npcStories.enabled;
      let round: NpcRoundOutcome[] = [];
      if (npcMode) {
        stage = 'npc round';
        out.status('the characters are thinking…');
        round = await runNpcRound(
          { stories, agents, memory: this.deps.memory, npcProfiles: this.deps.npcProfiles, threadLog, jobs, registry, contexts },
          story, turn, playerInput, aborter.signal,
        );
      }

      // Step 2 — context build. In summary-driven mode a cheap planner pass
      // decides which memories (and how deep) the storyteller needs (feature 4).
      let plan: ContextPlan | undefined;
      if (!npcMode && story.settings.context.summaryDriven && story.settings.context.plannerEnabled) {
        stage = 'context planner';
        out.status('gathering memories…');
        plan = await this.planContext(story, playerInput, turn.id, aborter.signal);
      }
      stage = 'context build';
      const ctx = contexts.forStoryteller(story, playerInput, {
        ...(plan ? { plan } : {}),
        ...(round.length ? { npcRound: round.map((r) => r.weave) } : {}),
      });

      const bound = registry.getForRole('storyteller', story.settings.roles.storyteller);
      const profileName = bound.name;
      stage = `storyteller (${bound.profile.model})`;
      const session = agents.ensureSession(storyId, 'storyteller', profileName);
      const storyteller = new Storyteller({ session, bound, threadLog, storyId });

      // Are there present major NPCs the storyteller might consult? If so, we buffer
      // pass-1 (it may be a draft that gets re-woven) rather than streaming it live.
      // NPC Story Mode: never — the NPCs already spoke, pass 1 streams live and
      // consult_npc directives are ignored.
      const scene = story.currentSceneId ? stories.getScene(story.currentSceneId) : undefined;
      const canConsult = !npcMode && (scene?.activeNpcIds.length ?? 0) > 0;

      // A delta gate that never leaks the ```directives fence to the player.
      const gate = this.makeGate(out);

      // Step 3 — storyteller pass 1. Streams live when no NPCs are present
      // (weaves then CONTINUE the text); buffered otherwise (weaves REWRITE it).
      const live = !canConsult;
      out.status('the storyteller is writing…');
      let draft = await storyteller.narrate(ctx, live ? gate.onDelta : undefined, { turnId: turn.id, signal: aborter.signal });
      let parsed = parseDirectives(draft);
      let storytellerCalls = 1;
      const narrationParts: string[] = [parsed.narration];
      const allRolls: ActionResolution[] = [];
      let consultCount = 0;
      let weaveCtx = ctx;

      // Hidden clock: minutes this turn spans, per the storyteller's
      // advance_time directives. Live continuations ADD narration (and time);
      // buffered weaves REWRITE the draft (so their total replaces it).
      const sumAdvance = (ds: Directive[]) =>
        ds.filter((d): d is Extract<Directive, { type: 'advance_time' }> => d.type === 'advance_time').reduce((n, d) => n + d.minutes, 0);
      let clockAdvance = sumAdvance(parsed.directives);

      // Steps 4–6 — the directive cascade. Consults and adjudications can beget
      // each other (an adjudicated outcome may demand an NPC's reaction, and a
      // consult may trigger an uncertain action), so a weave pass is allowed to
      // emit NEW directives, which we execute and weave again — capped.
      const MAX_STORYTELLER_CALLS = 3;
      while (storytellerCalls < MAX_STORYTELLER_CALLS) {
        const consults = canConsult ? parsed.directives.filter((d): d is Extract<Directive, { type: 'consult_npc' }> => d.type === 'consult_npc') : [];
        const resolveDirectives = story.settings.adjudicator.enabled
          ? parsed.directives.filter((d): d is Extract<Directive, { type: 'resolve_action' }> => d.type === 'resolve_action')
          : [];
        if (!consults.length && !resolveDirectives.length) break;

        // Adjudication: gather circumstances, judge, roll hidden dice (parallel).
        let weaveResolutions: ResolutionForWeave[] = [];
        if (resolveDirectives.length) {
          stage = 'adjudicator';
          out.status('fate weighs the attempt…');
          const results = await Promise.all(resolveDirectives.map((d) => this.resolveAction(story, turn.id, d, aborter.signal)));
          for (const r of results) if (r.resolution) allRolls.push(r.resolution);
          weaveResolutions = results.map((r) => r.weave);
        }

        let weaveReplies: NpcReplyForWeave[] = [];
        if (consults.length) {
          stage = 'npc consults';
          out.status('the characters are thinking…');
          const outcomes = await Promise.all(consults.map((c) => this.consultNpc(story, turn.id, c, playerInput, parsed.narration, aborter.signal)));
          weaveReplies = outcomes.map((o) => ({ name: o.name, dialogue: o.reply?.dialogue ?? '', action: o.reply?.action, error: o.error }));
          consultCount += consults.length;
        }

        stage = `storyteller weave (${bound.profile.model})`;
        if (live) {
          // The previous text already streamed — append a continuation.
          weaveCtx = contexts.withContinuation(weaveCtx, draft, { replies: weaveReplies, resolutions: weaveResolutions });
          out.status('the storyteller continues…');
          out.delta('\n\n');
          const g = this.makeGate(out);
          draft = await storyteller.narrate(weaveCtx, g.onDelta, { turnId: turn.id, signal: aborter.signal });
          parsed = parseDirectives(draft);
          narrationParts.push(parsed.narration);
          clockAdvance += sumAdvance(parsed.directives);
        } else {
          // Buffered — nothing shown yet, so the weave replaces the draft wholesale.
          weaveCtx = contexts.withNpcReplies(weaveCtx, draft, weaveReplies, weaveResolutions);
          out.status('the storyteller is weaving the reply…');
          gate.reset();
          draft = await storyteller.narrate(weaveCtx, gate.onDelta, { turnId: turn.id, signal: aborter.signal });
          parsed = parseDirectives(draft);
          narrationParts.length = 0;
          narrationParts.push(parsed.narration);
          clockAdvance = sumAdvance(parsed.directives) || clockAdvance;
        }
        storytellerCalls++;
      }

      if (npcMode) {
        const ignored = parsed.directives.filter((d) => d.type === 'consult_npc');
        if (ignored.length) logger.debug('consult_npc ignored in NPC story mode — the round already ran', { storyId, turnId: turn.id, count: ignored.length });
      }
      const leftover = parsed.directives.filter((d) => (!npcMode && d.type === 'consult_npc') || d.type === 'resolve_action');
      if (leftover.length) {
        logger.warn('directive cascade cap reached — dropping', { storyId, turnId: turn.id, dropped: leftover.map((d) => d.type) });
      }
      if (!live && storytellerCalls === 1) {
        // Buffered pass-1 with nothing to weave → replay the narration so the player sees it stream.
        gate.replay(parsed.narration);
      }
      const finalNarration = narrationParts.join('\n\n');
      const finalDirectives = parsed.directives;

      // Hidden clock: advance by what the storyteller declared, else the
      // default few minutes per exchange. The post-advance time is stamped
      // into the turn meta so the memory scribe dates this turn's facts.
      const newClock = stories.advanceClock(storyId, clockAdvance > 0 ? clockAdvance : DEFAULT_TURN_MINUTES);

      // Step 7 — emit.
      const promptTokens = estimateTokens(ctx.system) + ctx.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
      stories.updateTurn(turn.id, {
        narration: finalNarration,
        status: 'complete',
        meta: {
          durationMs: Date.now() - t0,
          promptTokensEst: promptTokens,
          outputTokensEst: estimateTokens(finalNarration),
          model: bound.profile.model,
          storytellerCalls,
          consults: consultCount,
          clockMin: newClock,
          // Who was present this turn — the basis for NPC Story Mode's
          // personalized excerpts (witnessed turns + gap notes). Stamped in
          // both modes; it is cheap and useful either way.
          presentNpcIds: scene?.activeNpcIds ?? [],
          // Hidden dice: numbers live here (and the debug UI), never in the story.
          // assessment included so a suspicious chance can be audited at a glance.
          ...(allRolls.length ? { rolls: allRolls.map((r) => ({ actor: r.actor, action: r.action, chance: r.chance, roll: r.roll, outcome: r.outcome, assessment: r.assessment })) } : {}),
        },
      });
      agents.appendMessage(session.id, { role: 'user', content: playerInput || '(begin)', turnId: turn.id });
      agents.appendMessage(session.id, { role: 'assistant', content: finalNarration, turnId: turn.id });

      const finalTurn = stories.getTurn(turn.id)!;
      out.final(finalTurn);

      // NPC Story Mode: persist each NPC's mind. Presence for everyone in the
      // scene (skipped NPCs still witnessed the round); rewritten notes and
      // the acted-marker only for NPCs that actually engaged. A roster id
      // whose character object no longer exists (deleted in the memory
      // browser, stale after a merge) would violate npc_profiles' FK — skip
      // it AND heal the roster so it cannot fail every subsequent turn.
      if (npcMode && scene) {
        stage = 'saving character minds';
        const updated: string[] = [];
        const stale: string[] = [];
        for (const oid of scene.activeNpcIds) {
          if (oid === story.settings.playerObjectId) continue;
          if (!this.deps.memory.getObject(oid)) {
            stale.push(oid);
            continue;
          }
          this.deps.npcProfiles.upsert(storyId, oid, { lastPresentTurnIdx: turn.index });
        }
        if (stale.length) {
          logger.warn('removing stale character ids from the scene roster', { storyId, sceneId: scene.id, stale });
          stories.setActiveNpcs(scene.id, scene.activeNpcIds.filter((oid) => !stale.includes(oid)));
        }
        for (const r of round) {
          if (!this.deps.memory.getObject(r.objectId)) continue; // deleted mid-turn
          const acted = !r.weave.skipped && !r.weave.error && !!(r.weave.dialogue || r.weave.intent);
          const patch: { notes?: string; lastActedTurnIdx?: number } = {};
          if (r.notes) patch.notes = truncateToTokens(r.notes, story.settings.npcStories.notesTokens);
          if (acted) patch.lastActedTurnIdx = turn.index;
          if (Object.keys(patch).length) {
            this.deps.npcProfiles.upsert(storyId, r.objectId, patch);
            updated.push(r.objectId);
          }
        }
        if (updated.length) this.deps.events.emit({ t: 'npc.profile.updated', storyId, objectIds: updated });
      }

      // Step 8 — scene effects: scene_break / npc_enter / npc_exit.
      this.applySceneDirectives(storyId, finalDirectives);

      // Step 9 — post-turn async scribes. NPC Story Mode replaces the memory
      // scribe (and everything chained off it) with the NPCs' own notes.
      jobs.enqueue('scribe_story', { storyId, turnId: turn.id, payload: { mode: 'scene', turnId: turn.id } });
      if (!npcMode) jobs.enqueue('scribe_memory', { storyId, turnId: turn.id, payload: { turnId: turn.id } });

      return finalTurn;
    } catch (err) {
      const cancelled = aborter.signal.aborted;
      const message = cancelled ? (err instanceof Error ? err.message : String(err)) : `${stage}: ${err instanceof Error ? err.message : String(err)}`;
      stories.updateTurn(turn.id, { status: cancelled ? 'rejected' : 'error', meta: { error: message } });
      logger.warn('turn failed', { storyId, turnId: turn.id, cancelled, message });
      if (cancelled) out.rejected(turn.id, 'cancelled');
      else out.error(turn.id, message);
      return stories.getTurn(turn.id);
    } finally {
      this.aborters.delete(storyId);
    }
  }

  /**
   * Run the context_planner (feature 4). Never throws: any failure (no model
   * bound, bad JSON, abort) degrades to plain lexical retrieval off the input.
   */
  private async planContext(story: Story, playerInput: string, turnId: string, signal: AbortSignal): Promise<ContextPlan | undefined> {
    const { registry, agents, threadLog, stories, summaries, memory } = this.deps;
    try {
      const bound = registry.getForRole('context_planner', story.settings.roles.context_planner);
      const session = agents.ensureSession(story.id, 'context_planner', bound.name);
      const planner = new ContextPlanner({ session, bound, threadLog, storyId: story.id });

      const scene = story.currentSceneId ? stories.getScene(story.currentSceneId) : undefined;
      const presentCharacters = (scene?.activeNpcIds ?? [])
        .map((npcId) => memory.getObject(npcId)?.name)
        .filter((n): n is string => !!n);
      return await planner.plan(
        {
          digest: summaries.getStoryDigest(story.id)?.content ?? '',
          sceneSummary: story.currentSceneId ? summaries.getSceneSummary(story.currentSceneId)?.content ?? '' : '',
          presentCharacters,
          playerInput,
        },
        { turnId, signal },
      );
    } catch (err) {
      if (signal.aborted) throw err; // a user cancel must still cancel the turn
      logger.warn('context planner failed — falling back to lexical retrieval', { storyId: story.id, err: (err as Error).message });
      return undefined;
    }
  }

  /**
   * Adjudicate one uncertain attempt (feature: the resolution AI). The ENGINE
   * gathers the circumstances mechanically — the actor's recorded sheet,
   * retrieval over the action text, the location — so the storyteller doesn't
   * have to remember everything. The adjudicator judges a success chance; a
   * hidden d100 decides. Never throws (except on user cancel): a failed
   * adjudication degrades to "storyteller resolves narratively".
   */
  private async resolveAction(
    story: Story,
    turnId: string,
    directive: Extract<Directive, { type: 'resolve_action' }>,
    signal: AbortSignal,
  ): Promise<{ resolution?: ActionResolution; weave: ResolutionForWeave }> {
    const { memory, registry, agents, threadLog, stories } = this.deps;
    try {
      const bound = registry.getForRole('adjudicator', story.settings.roles.adjudicator);
      const session = agents.ensureSession(story.id, 'adjudicator', bound.name);
      const adjudicator = new Adjudicator({ session, bound, threadLog, storyId: story.id });

      const factors = directive.factors ?? [];
      let actorObj = memory.findByName(story.id, directive.actor);
      // "the player" / "you" → the player character's recorded sheet, if one exists.
      if (!actorObj && story.settings.playerObjectId && /\b(player|you|yourself)\b/i.test(directive.actor)) {
        actorObj = memory.getObject(story.settings.playerObjectId);
      }
      const actorView = actorObj ? memory.getObjectView(actorObj.id, { kind: 'storyteller' }, { maxTokens: 400 }) : undefined;
      const retrieval = searchFacts(memory, story.id, { kind: 'storyteller' }, `${directive.action} ${factors.join(' ')}`, { maxTokens: 400 });
      const scene = story.currentSceneId ? stories.getScene(story.currentSceneId) : undefined;
      const location = scene?.locationObjectId ? memory.getObjectView(scene.locationObjectId, { kind: 'storyteller' }, { maxTokens: 200 }) : undefined;

      const reply = await adjudicator.judge(
        {
          actor: directive.actor,
          action: directive.action,
          factors,
          actorSheet: actorView ? renderObjectView(actorView) : '',
          circumstances: renderRetrieval(retrieval),
          sceneState: location ? renderObjectView(location) : '',
        },
        { turnId, signal },
      );

      const chance = clampChance(reply.successChance);
      const roll = 1 + Math.floor((this.deps.rng ?? Math.random)() * 100);
      const outcome = outcomeFromRoll(chance, roll);
      logger.info('action adjudicated', { storyId: story.id, turnId, actor: directive.actor, action: directive.action, chance, roll, outcome });
      return {
        resolution: { actor: directive.actor, action: directive.action, chance, roll, outcome, assessment: reply.assessment, complication: reply.complication, keyFactors: reply.keyFactors },
        weave: { actor: directive.actor, action: directive.action, guidance: OUTCOME_GUIDANCE[outcome], complication: reply.complication || undefined },
      };
    } catch (err) {
      if (signal.aborted) throw err; // a user cancel must still cancel the turn
      logger.warn('adjudication failed — storyteller resolves narratively', { storyId: story.id, actor: directive.actor, err: (err as Error).message });
      return {
        weave: { actor: directive.actor, action: directive.action, guidance: 'the referee is unavailable — decide this outcome yourself, fairly, without guaranteeing success' },
      };
    }
  }

  /** Consult one NPC. Never throws — a failed consult degrades to an error note. */
  private async consultNpc(
    story: Story,
    turnId: string,
    directive: Extract<Directive, { type: 'consult_npc' }>,
    playerInput: string,
    moment: string,
    signal: AbortSignal,
  ): Promise<ConsultOutcome> {
    const { agents, threadLog, registry, contexts } = this.deps;
    const obj = resolveNpc(this.npcDeps(), story.id, directive.npcName);
    if (!obj) return { name: directive.npcName, error: 'unknown-npc' };

    try {
      const bound = registry.getForRole('npc', story.settings.roles.npc);
      const profileName = bound.name;
      const sessionBefore = agents.listSessions(story.id).find((s) => s.role === 'npc' && s.npcObjectId === obj.id);
      const wasDormant = sessionBefore?.state === 'dormant';
      const session = agents.ensureSession(story.id, 'npc', profileName, obj.id);
      if (session.state !== 'active') agents.setState(session.id, 'active');

      const ctx = contexts.forNpc(story, obj.id, {
        situation: directive.situation ?? 'respond to the player',
        playerInput,
        moment,
        wasDormant,
      });

      const reply = await new NpcAgent({ session, bound, threadLog, storyId: story.id }).respond(ctx, { turnId, signal });
      this.applyReveals(obj.id, reply, turnId);
      agents.appendMessage(session.id, { role: 'assistant', content: JSON.stringify(reply), turnId });
      return { name: obj.name, objectId: obj.id, reply };
    } catch (err) {
      logger.warn('npc consult failed', { story: story.id, npc: obj.name, err: (err as Error).message });
      return { name: obj.name, objectId: obj.id, error: (err as Error).message };
    }
  }

  /** revealsFactIds → grant the player knowledge of those facts. */
  private applyReveals(npcObjectId: string, reply: NpcReply, turnId: string): void {
    for (const factId of reply.revealsFactIds ?? []) {
      const fact = this.deps.memory.getFact(factId);
      if (fact) this.deps.memory.linkKnowledge(factId, { type: 'player' }, { learnedTurnId: turnId });
    }
  }

  private applySceneDirectives(storyId: string, directives: Directive[]): void {
    for (const d of directives) {
      if (d.type === 'scene_break') {
        breakScene({ stories: this.deps.stories, jobs: this.deps.jobs, events: this.deps.events }, storyId, { title: d.title, carryNpcs: this.resolveNames(storyId, d.carryNpcs) });
      } else if (d.type === 'npc_enter') {
        npcEnter(this.npcDeps(), storyId, d.name);
      } else if (d.type === 'npc_exit') {
        npcExit(this.npcDeps(), storyId, d.name);
      }
      // roll — post-MVP.
    }
  }

  private resolveNames(storyId: string, names?: string[]): string[] {
    if (!names) return [];
    return names.map((n) => resolveNpc(this.npcDeps(), storyId, n)?.id).filter((x): x is string => !!x);
  }

  /** A delta forwarder that suppresses everything from the first ``` fence onward. */
  private makeGate(out: TurnEmitter) {
    let acc = '';
    let sent = 0;
    return {
      onDelta: (chunk: string) => {
        acc += chunk;
        const display = acc.split('```')[0];
        if (display.length > sent) {
          out.delta(display.slice(sent));
          sent = display.length;
        }
      },
      reset: () => {
        acc = '';
        sent = 0;
      },
      replay: (text: string) => {
        for (let i = 0; i < text.length; i += 24) out.delta(text.slice(i, i + 24));
      },
    };
  }
}
