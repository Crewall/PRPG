import type { Config } from './config/config.ts';
import { openDb, migrate } from './db/db.ts';
import type { Db } from './db/db.ts';
import { createStoryStore } from './db/stores/storyStore.ts';
import { createAgentStore } from './db/stores/agentStore.ts';
import { createThreadLog } from './db/stores/threadLog.ts';
import { createSettingsStore } from './db/stores/settingsStore.ts';
import { createSummaryStore } from './db/stores/summaryStore.ts';
import { createJobStore } from './db/stores/jobStore.ts';
import { createMemoryStore } from './db/stores/memoryStore.ts';
import { createSuggestionStore } from './db/stores/suggestionStore.ts';
import { createSnapshotStore } from './db/stores/snapshotStore.ts';
import { createBranchStore } from './db/stores/branchStore.ts';
import { createNpcProfileStore } from './db/stores/npcProfileStore.ts';
import { createUsageStore } from './db/stores/usageStore.ts';
import { createSheetStore, createVariableStore, createThoughtStore, createNameStore, createTieStore, createMetStore } from './db/stores/mindsStore.ts';
import { createThreadStore } from './db/stores/threadStore.ts';
import { createRegistry } from './llm/registry.ts';
import type { DriverFactory, LlmRegistry } from './llm/registry.ts';
import { createSettingsService } from './config/settingsService.ts';
import type { SettingsService } from './config/settingsService.ts';
import { setPromptOverrideProvider } from './agents/prompts.ts';
import { createContextBuilder } from './orchestrator/contextBuilder.ts';
import { TurnPipeline } from './orchestrator/turnPipeline.ts';
import { JobWorker } from './orchestrator/postTurn.ts';
import { createScribeStoryHandler, createNpcSeedHandler } from './orchestrator/handlers.ts';
import { createScribeMemoryHandler, createMemoryMaintenanceHandler, createArchiveFadedHandler, createNpcDossierHandler } from './orchestrator/memoryHandlers.ts';
import { EventBus } from './util/events.ts';
import { createMindsNatureHandler, createMindsSeedHandler } from './minds/seed.ts';
import { createMindsCompactHandler } from './minds/compaction.ts';

// The wired application: stores + registry + orchestrator + job worker. Built
// once at boot (src/index.ts) and shared by the API/WS layers. Also built
// directly in tests with a ReplayDriver factory.
export interface App {
  config: Config;
  db: Db;
  events: EventBus;
  stories: ReturnType<typeof createStoryStore>;
  agents: ReturnType<typeof createAgentStore>;
  threadLog: ReturnType<typeof createThreadLog>;
  settings: ReturnType<typeof createSettingsStore>;
  summaries: ReturnType<typeof createSummaryStore>;
  jobs: ReturnType<typeof createJobStore>;
  memory: ReturnType<typeof createMemoryStore>;
  suggestions: ReturnType<typeof createSuggestionStore>;
  snapshots: ReturnType<typeof createSnapshotStore>;
  npcProfiles: ReturnType<typeof createNpcProfileStore>;
  usage: ReturnType<typeof createUsageStore>;
  sheets: ReturnType<typeof createSheetStore>;
  variables: ReturnType<typeof createVariableStore>;
  thoughts: ReturnType<typeof createThoughtStore>;
  names: ReturnType<typeof createNameStore>;
  ties: ReturnType<typeof createTieStore>;
  met: ReturnType<typeof createMetStore>;
  threads: ReturnType<typeof createThreadStore>;
  settingsService: SettingsService;
  registry: LlmRegistry;
  pipeline: TurnPipeline;
  worker: JobWorker;
  close(): void;
}

export function createApp(config: Config, opts: { driverFactory?: DriverFactory; dbPath?: string; startWorker?: boolean; rng?: () => number } = {}): App {
  const db = openDb(opts.dbPath ?? config.db.path);
  migrate(db);

  const events = new EventBus();
  const stories = createStoryStore(db);
  const agents = createAgentStore(db);
  const threadLog = createThreadLog(db, events);
  const settings = createSettingsStore(db);
  const summaries = createSummaryStore(db);
  const jobs = createJobStore(db);
  const memory = createMemoryStore(db);
  const suggestions = createSuggestionStore(db);
  const snapshots = createSnapshotStore(db);
  const branches = createBranchStore(db);
  const npcProfiles = createNpcProfileStore(db);
  const usage = createUsageStore(db);
  const sheets = createSheetStore(db);
  const variables = createVariableStore(db);
  const thoughts = createThoughtStore(db);
  const names = createNameStore(db);
  const ties = createTieStore(db);
  const met = createMetStore(db);
  const threads = createThreadStore(db);

  // Runtime settings: seed from config.json, then the DB is the source of truth.
  // The registry reads the compiled effective config live, and prompt overrides
  // route through the settings service.
  const settingsService = createSettingsService(settings, config);
  setPromptOverrideProvider((name) => settingsService.promptOverride(name));
  // Every model call is counted per connection per UTC day (free-model limits, docs/12 §6.1).
  const registry = createRegistry(() => settingsService.effective(), opts.driverFactory, {
    onRequest: (connectionId) => usage.increment(connectionId),
    // An overloaded provider: the page says it is waiting instead of looking stuck.
    onWait: (connectionId, info) => events.emit({ t: 'provider.waiting', connectionId, ...info }),
  });
  const contexts = createContextBuilder({ stories, summaries, memory, npcProfiles, verbosityOverride: () => settingsService.verbosityOverride() });
  const pipeline = new TurnPipeline({
    stories, agents, threadLog, jobs, memory, summaries, snapshots, branches, npcProfiles, registry, contexts, events, rng: opts.rng,
    db, sheets, variables, thoughts, names, ties, met, threads, verbosityOverride: () => settingsService.verbosityOverride(), guidelinesDefault: () => settingsService.guidelinesDefault(),
  });

  // Job worker + handlers (post-turn scribes; player path never awaits these).
  const worker = new JobWorker(jobs, events, { concurrency: () => settingsService.performance().jobConcurrency });
  const handlerDeps = { db, stories, summaries, agents, threadLog, registry, events, memory, npcProfiles, suggestions, jobs };
  worker.register('scribe_story', createScribeStoryHandler(handlerDeps));
  worker.register('scribe_memory', createScribeMemoryHandler(handlerDeps));
  worker.register('memory_maintenance', createMemoryMaintenanceHandler(handlerDeps));
  worker.register('archive_faded', createArchiveFadedHandler(handlerDeps));
  worker.register('npc_dossier', createNpcDossierHandler(handlerDeps));
  worker.register('npc_seed', createNpcSeedHandler(handlerDeps));
  const mindsJobDeps = { ...handlerDeps, sheets, variables, thoughts, names, ties, met, threads, verbosityOverride: () => settingsService.verbosityOverride(), guidelinesDefault: () => settingsService.guidelinesDefault() };
  worker.register('minds_seed', createMindsSeedHandler(mindsJobDeps));
  worker.register('minds_nature', createMindsNatureHandler(mindsJobDeps));
  worker.register('minds_compact', createMindsCompactHandler(mindsJobDeps));

  if (opts.startWorker !== false) worker.start();

  return {
    config,
    db,
    events,
    stories,
    agents,
    threadLog,
    settings,
    summaries,
    jobs,
    memory,
    suggestions,
    snapshots,
    npcProfiles,
    usage,
    sheets,
    variables,
    thoughts,
    names,
    ties,
    met,
    threads,
    settingsService,
    registry,
    pipeline,
    worker,
    close: () => {
      worker.stop();
      db.close();
    },
  };
}
