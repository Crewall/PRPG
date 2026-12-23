// PRPG web client — dependency-free, zero build step.
// Home (stories) + Play (streamed transcript, scene control, memory browser,
// summaries & threads under a debug flag, /look perception command).
// Svelte is nominated for later polish (docs/07); this is the working baseline.

import { h, api } from './ui.js';
import { openHelp, helpLink, firstRunHint } from './help.js';
import * as minds from './minds.js';
import './back.js'; // Android back closes the top dialog or the side panel
import { checkVersion, versionInfo } from './version.js'; // reload / restart after an update

/** The last character typed in the player form on this device (docs/11 §2.1): the prefill when the server has none. */
const LAST_PC_KEY = 'prpg.lastPlayer';

const app = document.getElementById('app');
// Clipboard copy that also works on plain-http LAN/Termux, where the async
// Clipboard API is unavailable (needs a secure context): fall back to a hidden
// textarea + execCommand. Returns true on success.
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.append(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

function route() {
  const hash = location.hash.slice(1) || '/';
  if (hash.startsWith('/play/')) return renderPlay(hash.slice('/play/'.length));
  if (hash.startsWith('/settings/prompts/')) return renderPromptEditor(decodeURIComponent(hash.slice('/settings/prompts/'.length)));
  if (hash === '/settings/seeds') return renderSeedsEditor();
  if (hash === '/settings/style') return renderStyleEditor();
  if (hash === '/settings') return renderSettings();
  return renderHome();
}
window.addEventListener('hashchange', route);

// General Settings opened from inside a story (Story options): its pages offer the way back (docs/10 §11).
const RETURN_KEY = 'prpg.settingsReturn';
const settingsReturn = () => { try { return sessionStorage.getItem(RETURN_KEY) || ''; } catch { return ''; } };
const setSettingsReturn = (v) => { try { v ? sessionStorage.setItem(RETURN_KEY, v) : sessionStorage.removeItem(RETURN_KEY); } catch {} };
function backToStoryBtn() {
  const back = settingsReturn();
  return back ? h('button', { class: 'ghost small', onclick: () => { setSettingsReturn(''); location.hash = back; } }, '← Back to the story') : null;
}

function topbar(...right) {
  return h('div', { class: 'topbar' },
    h('h1', { onclick: () => (location.hash = '/'), style: 'cursor:pointer' }, 'PRPG'),
    h('span', { class: 'spacer' }),
    ...right,
    h('button', { class: 'ghost small help-btn', title: 'How it works', onclick: () => openHelp() }, '?'),
  );
}

const SECRETS_PLACEHOLDER = 'e.g.\nTom is the informant. He breaks if someone mentions his sister.\nThe ledger is a forgery; nobody knows yet.\nThe flood comes on the third night.';
const GUIDE_PLACEHOLDER = 'e.g.\nShort sentences, dry humour, no purple prose.\nThird person, past tense.\nMagic always has a price.\nNever skip time without asking.';

// ---------------- Home ----------------
async function renderHome() {
  setSettingsReturn('');
  app.replaceChildren(topbar(), h('div', { class: 'scroll' }, h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Loading…'))));
  let stories = [];
  try { stories = await api.get('/api/stories'); } catch {}

  const list = stories.length
    ? stories.map((s) =>
        h('div', { class: 'card story-card', onclick: () => (location.hash = `/play/${s.id}`) },
          h('div', { class: 'meta' }, h('div', { class: 'title' }, s.title, s.settings?.engine && s.settings.engine !== 'minds' ? h('span', { class: 'badge legacy', title: 'Runs on a retired engine: it keeps working, new stories use Minds' }, s.settings.engine === 'npc_stories' ? 'legacy · NPC story mode' : 'legacy · classic') : null), h('div', { class: 'sub' }, `updated ${new Date(s.updatedAt).toLocaleString()}`)),
          h('button', { class: 'link', onclick: async (ev) => { ev.stopPropagation(); if (confirm('Delete this story?')) { await api.del(`/api/stories/${s.id}?hard=true`); try { localStorage.removeItem(`prpg.draft.${s.id}`); } catch {} route(); } } }, 'delete'),
        ),
      )
    : [h('div', { class: 'empty' }, 'No stories yet. Create one below to begin.')];

  const titleIn = h('input', { placeholder: 'Story title (optional)' });
  const seedIn = h('textarea', { rows: '4', placeholder: 'Premise / opening seed… (optional)' });
  const genreIn = h('input', { placeholder: 'Genre (optional)' });
  // Style and rules (docs/10 §8.5): starts as the default from Settings; left alone, the story follows the default.
  const guideIn = h('textarea', { rows: '5', placeholder: GUIDE_PLACEHOLDER });
  let guideDefault = '';
  api.get('/api/settings/style').then((d) => { guideDefault = d.guidelines || ''; if (!guideIn.value) guideIn.value = guideDefault; }).catch(() => {});
  const secretsIn = h('textarea', { rows: '4', placeholder: SECRETS_PLACEHOLDER });
  const createBtn = h('button', { class: 'primary' }, 'Create & play');

  // Premise randomizer: the engine rolls N (1–12) atomic seed elements and a
  // model weaves them into a premise + title + genre. A filled title and/or
  // genre is kept fixed and woven into the result; all fields stay editable.
  const seedCount = h('input', { type: 'number', min: '1', max: '12', step: '1', value: '5', style: 'width:60px' });
  const seedNote = h('div', { class: 'sub', style: 'margin-top:6px' });
  const randomBtn = h('button', { class: 'ghost' }, '🎲 Randomize');
  let rollTimer = null;
  randomBtn.addEventListener('click', async () => {
    let n = parseInt(seedCount.value, 10); if (!(n >= 1 && n <= 12)) n = 5; seedCount.value = String(n);
    randomBtn.disabled = true; seedNote.className = 'sub'; seedNote.textContent = '';
    const t0 = Date.now();
    const tick = () => { randomBtn.textContent = `🎲 rolling… ${Math.round((Date.now() - t0) / 1000)}s`; };
    tick(); rollTimer = setInterval(tick, 1000);
    // A filled title/genre is sent as a fixed constraint the premise weaves in.
    const body = { count: n };
    if (titleIn.value.trim()) body.title = titleIn.value.trim();
    if (genreIn.value.trim()) body.genre = genreIn.value.trim();
    try {
      const r = await api.post('/api/stories/randomize', body);
      titleIn.value = r.title || titleIn.value;
      genreIn.value = r.genre || genreIn.value;
      seedIn.value = r.premise || seedIn.value;
      seedNote.className = 'sub ok'; seedNote.textContent = `✓ rolled ${(r.seeds || []).length}: ${(r.seeds || []).join(' · ')}`;
    } catch (e) { seedNote.className = 'sub err'; seedNote.textContent = '✗ randomize failed: ' + e.message; }
    clearInterval(rollTimer); rollTimer = null;
    randomBtn.disabled = false; randomBtn.textContent = '🎲 Randomize';
  });
  createBtn.addEventListener('click', async () => {
    createBtn.disabled = true; createBtn.textContent = 'Creating…';
    try {
      const story = await api.post('/api/stories', { title: titleIn.value || 'Untitled Story', seed: seedIn.value, settings: { genre: genreIn.value || 'freeform', ...(guideIn.value.trim() !== guideDefault ? { guidelines: guideIn.value.trim() } : {}), ...(secretsIn.value.trim() ? { minds: { narratorNotes: secretsIn.value.trim() } } : {}) } });
      location.hash = `/play/${story.id}`;
    } catch (e) { alert('Create failed: ' + e.message); createBtn.disabled = false; createBtn.textContent = 'Create & play'; }
  });

  app.replaceChildren(
    topbar(h('button', { class: 'ghost small', onclick: () => (location.hash = '/settings') }, '⚙ Settings')),
    h('div', { class: 'scroll' }, h('div', { class: 'container' },
      h('h2', {}, 'Your stories'), ...list,
      h('div', { class: 'card' },
        h('h3', { style: 'margin-top:0' }, 'New story'),
        h('div', { class: 'sub' }, 'A narrator plus a separate mind for every character (the Minds engine). You choose who you play before the story opens. ', helpLink('engine')),
        h('label', {}, 'Title'), titleIn, h('label', {}, 'Genre'), genreIn, h('label', {}, 'Premise seed'), seedIn,
        h('details', { style: 'margin-top:10px' }, h('summary', { class: 'sub' }, 'Style and rules for the narrator ', helpLink('style-rules')), guideIn,
          h('div', { class: 'sub' }, 'Starts as the default from Settings. Change it here for this story only.')),
        h('details', { style: 'margin-top:10px' }, h('summary', { class: 'sub' }, 'Secret notes for the narrator ', helpLink('secret-notes')), secretsIn),
        h('div', { class: 'row', style: 'margin-top:14px; gap:10px; flex-wrap:wrap' }, createBtn, randomBtn, h('span', { class: 'sub' }, 'seeds'), seedCount),
        seedNote,
      ),
    )),
  );
}

// ---------------- Play ----------------
async function renderPlay(storyId) {
  setSettingsReturn('');
  let story;
  try { story = await api.get(`/api/stories/${storyId}`); } catch { location.hash = '/'; return; }
  let debug = !!(story.settings?.debug?.showThreads);

  const transcript = h('div', { class: 'transcript' });
  const scrollBox = h('div', { class: 'scroll' }, h('div', { class: 'container' }, transcript));
  const wsDot = h('span', { class: 'wsdot' });
  const sceneLabel = h('span', { class: 'badge' }, story.scene?.title || 'Scene');
  const input = h('textarea', { rows: '1', placeholder: 'What do you do?  (Ctrl+Enter to send · /look <name>, /scene, /retry)' });
  const sendBtn = h('button', { class: 'primary' }, 'Send');
  // The unsent text is kept per story in this browser, so leaving the story (or a reload, or Android dropping the
  // tab) doesn't lose it. It is written on every change and cleared only once the message is on its way.
  const DRAFT_KEY = `prpg.draft.${storyId}`;
  const saveDraft = () => { try { input.value ? localStorage.setItem(DRAFT_KEY, input.value) : localStorage.removeItem(DRAFT_KEY); } catch {} };
  const clearInput = () => { input.value = ''; input.style.height = 'auto'; saveDraft(); };
  try { input.value = localStorage.getItem(DRAFT_KEY) || ''; } catch {}
  const cancelBtn = h('button', { class: 'ghost', disabled: true }, 'Stop');
  const rewindBtn = h('button', { class: 'ghost', title: 'Delete the last response and edit your message (restores summaries & memory to before it)' }, 'Edit');

  // Dialogue mode (Minds, docs/10 §7): a direct back-and-forth with one character.
  // Ending it = sending a normal message (or an empty one); the server wraps it up.
  let dialogue = null; // { partner, name }
  const dialogueLabel = h('span', {});
  const endTalkBtn = h('button', { class: 'small', title: 'End the conversation; the narrator wraps it up and tells everyone else what they noticed' }, 'End conversation');
  const actBtn = h('button', { class: 'small', title: 'End the conversation by doing something: what you typed is sent as a normal action' }, 'Act');
  const dialogueBar = h('div', { class: 'dialogue-bar', style: 'display:none' }, dialogueLabel, endTalkBtn, actBtn);
  // Revert (docs/10 §10a): one step back after a regenerate, Edit, remove or edit — usable once.
  const undoBtn = h('button', { class: 'small' }, '↶ Revert');
  const undoBar = h('div', { class: 'undo-bar', style: 'display:none' }, undoBtn);
  const DEFAULT_PLACEHOLDER = input.placeholder;
  function setDialogue(d) {
    dialogue = d;
    dialogueBar.style.display = d ? '' : 'none';
    dialogueLabel.textContent = d ? `💬 Talking with ${d.name} — only they hear you.` : '';
    input.placeholder = d ? `"What you say" (small gestures outside the quotes) — Ctrl+Enter to send` : DEFAULT_PLACEHOLDER;
    sendBtn.textContent = d ? 'Say' : 'Send';
    refreshSceneHeader();
    updateInputPreview();
  }
  endTalkBtn.addEventListener('click', () => { if (busy) return; setDialogue(null); submitText('', false); });

  // Minds UI state: advanced mode (per story, this browser only), characters made to act next round (⚡) or given
  // the floor (⚡⚡, docs/10 §5.1e).
  const forced = new Set();
  const floor = new Set();
  const marks = (oid) => (floor.has(oid) ? ' ⚡⚡' : forced.has(oid) ? ' ⚡' : '');
  const ADV_KEY = `prpg.advanced.${storyId}`;
  let advanced = false;
  try { advanced = localStorage.getItem(ADV_KEY) === '1'; } catch {}
  const setAdvanced = (on) => {
    advanced = on;
    try { localStorage.setItem(ADV_KEY, on ? '1' : '0'); } catch {}
    refreshSceneHeader(); renderDrawer();
  };
  const mindsCtx = {
    storyId,
    advanced: () => advanced,
    busy: () => busy,
    forced,
    floor,
    marks,
    dialoguePartner: () => dialogue?.partner,
    talk: (c) => setDialogue({ partner: c.objectId, name: c.name }),
    // ⚡ cycles: off → act next round → give them the floor → off.
    toggleForce: (c) => {
      const id = c.objectId;
      if (floor.has(id)) floor.delete(id);
      else if (forced.has(id)) { forced.delete(id); floor.add(id); }
      else forced.add(id);
      refreshSceneHeader(); if (activeTab === 'cast') renderDrawer();
    },
    branch: (turnId) => branchFrom(turnId),
    refresh: () => { refreshSceneHeader(); if (activeTab === 'cast' || activeTab === 'pov') renderDrawer(); },
  };
  // How the box will be read (Minds): said / tried / note — and the syntax when it is empty. Hidden until the
  // small ? in the corner of the box is pressed, so it never takes room from the chat.
  const inputPreview = h('div', { class: 'input-preview', style: 'display:none' });
  let syntaxOpen = false;
  const syntaxBtn = h('button', { class: 'syntax-toggle', type: 'button', title: 'How to write: "said aloud", what you try, ((note to the narrator))' }, '?');
  syntaxBtn.addEventListener('click', () => {
    if (story.settings?.engine !== 'minds') { openHelp('input-syntax'); return; }
    syntaxOpen = !syntaxOpen;
    syntaxBtn.classList.toggle('on', syntaxOpen);
    updateInputPreview();
  });
  const updateInputPreview = () => {
    if (story.settings?.engine !== 'minds' || !syntaxOpen) { inputPreview.style.display = 'none'; return; }
    const lanes = h('span', { class: 'lanes' });
    minds.renderInputPreview(lanes, input.value, { dialogue: !!dialogue });
    inputPreview.replaceChildren(
      input.value.trim() ? lanes : h('span', { class: 'sub' }, dialogue ? '"what you say" · a small gesture outside the quotes' : '"quotes" = said aloud · the rest = what you try · ((…)) = note to the narrator'),
      helpLink('input-syntax', 'How to write your message'));
    lanes.style.display = '';
    inputPreview.style.display = '';
  };
  actBtn.addEventListener('click', () => {
    if (busy) return;
    const text = input.value.trim();
    setDialogue(null);
    if (submitText(text, false)) clearInput();
  });
  const drawer = h('div', { class: 'drawer' });

  // Agent status bar (feature): a live view of what each AI agent is doing this
  // round, fed by thread.activity events. Hidden by default, toggled from the
  // topbar, closable. State resets whenever the player sends new input.
  const AGENT_BAR_ROLES = ['context_planner', 'storyteller', 'adjudicator', 'npc', 'scribe_story', 'scribe_memory'];
  const agentStatus = new Map(); // role -> { attempt, status: 'waiting' | 'ok' | 'error' }
  const agentChips = h('div', { class: 'agent-chips' });
  const agentBar = h('div', { class: 'agent-bar gone' },
    h('span', { class: 'sub agent-bar-title' }, 'Agents'),
    agentChips,
    h('button', { class: 'link agent-bar-close', title: 'Hide the agent bar', onclick: () => toggleAgentBar(false) }, '✕'));
  const agentBarBtn = h('button', { class: 'ghost small' }, '📊 Agents');
  agentBarBtn.addEventListener('click', () => toggleAgentBar(agentBar.classList.contains('gone')));
  function toggleAgentBar(show) {
    agentBar.classList.toggle('gone', !show);
    agentBarBtn.classList.toggle('on', show);
  }
  let agentTimer = null;
  function renderAgentBar() {
    const extra = [...agentStatus.keys()].filter((r) => !AGENT_BAR_ROLES.includes(r));
    let anyWaiting = false;
    // Compact: only the agents that ran this round (the rest would all read "none").
    const shown = [...AGENT_BAR_ROLES, ...extra].filter((r) => agentStatus.has(r));
    if (!shown.length) agentChips.replaceChildren(h('span', { class: 'sub' }, 'idle: nothing has run since your last message'));
    else agentChips.replaceChildren(...shown.map((role) => {
      const s = agentStatus.get(role);
      const label = ROLE_LABELS[role] || role;
      let txt = 'none', cls = 'none';
      if (s) {
        cls = s.status;
        if (s.status === 'waiting') { anyWaiting = true; txt = `req ${s.attempt} · waiting ${Math.round((Date.now() - s.startedAt) / 1000)}s`; }
        else if (s.status === 'ok') txt = `req ${s.attempt} · OK ${s.ms != null ? '· ' + (s.ms / 1000).toFixed(1) + 's' : ''}`.trim();
        else txt = `req ${s.attempt} · error`;
      }
      return h('span', { class: `agent-chip ${cls}` }, `${label}: ${txt}`);
    }));
    // While anything is waiting, tick the elapsed counters once a second.
    if (anyWaiting && !agentTimer) agentTimer = setInterval(() => {
      if (!agentBar.isConnected) { clearInterval(agentTimer); agentTimer = null; return; }
      renderAgentBar();
    }, 1000);
    if (!anyWaiting && agentTimer) { clearInterval(agentTimer); agentTimer = null; }
  }
  function noteAgentActivity(entry) {
    if (!entry || !entry.agentRole) return;
    const role = entry.agentRole, cur = agentStatus.get(role);
    if (entry.direction === 'request') {
      // A fresh request while still 'waiting' means a retry (jobs re-run on failure).
      agentStatus.set(role, { attempt: cur && cur.status === 'waiting' ? cur.attempt + 1 : 1, status: 'waiting', startedAt: Date.now() });
    } else {
      const ms = cur && cur.startedAt ? Date.now() - cur.startedAt : null;
      agentStatus.set(role, { attempt: cur ? cur.attempt : 1, status: 'ok', ms });
    }
    renderAgentBar();
  }
  function markAgentError(role) {
    const cur = agentStatus.get(role);
    agentStatus.set(role, { attempt: cur ? cur.attempt : 1, status: 'error' });
    renderAgentBar();
  }
  function resetAgentStatus() { agentStatus.clear(); renderAgentBar(); }
  renderAgentBar();

  // Story options popover — the settings you touch during play: verbosity
  // slider, adjudicator on/off, context mode, salience.
  const patchSettings = async (patch) => {
    const updated = await api.patch(`/api/stories/${storyId}`, { settings: patch });
    // The server resolves linked settings (engine ↔ NPC story mode); adopt its result.
    story.settings = updated?.settings || { ...(story.settings || {}), ...patch };
  };
  const VERBOSITY_LABELS = ['', 'terse', 'brief', 'balanced', 'rich', 'expansive'];
  function showStoryOptions() {
    const s = story.settings || {};
    // Verbosity slider (storyteller reply length, 1–5).
    const vLabel = h('span', { class: 'sub' }, `${s.verbosity || 3} — ${VERBOSITY_LABELS[s.verbosity || 3]}`);
    const vSlider = h('input', { type: 'range', min: '1', max: '5', step: '1', value: String(s.verbosity || 3) });
    vSlider.addEventListener('input', () => { vLabel.textContent = `${vSlider.value} — ${VERBOSITY_LABELS[Number(vSlider.value)]}`; });
    vSlider.addEventListener('change', () => patchSettings({ verbosity: Number(vSlider.value) }));

    // Tone: the narrator voice fed to the storyteller's {{tone}} — per story.
    const toneIn = h('input', { value: s.tone || '', placeholder: 'immersive, second-person present tense' });
    const toneStatus = h('span', { class: 'sub' });
    toneIn.addEventListener('change', async () => {
      toneStatus.textContent = 'saving…';
      try { await patchSettings({ tone: toneIn.value }); toneStatus.className = 'sub ok'; toneStatus.textContent = '✓'; }
      catch (e) { toneStatus.className = 'sub err'; toneStatus.textContent = '✗ ' + e.message; }
    });

    // Style and rules (docs/10 §8.5): follow the default from Settings, or this story's own text.
    const guideIn = h('textarea', { rows: '6', placeholder: GUIDE_PLACEHOLDER });
    const guideStatus = h('span', { class: 'sub' });
    const guideSel = h('select', {}, h('option', { value: 'default' }, 'The default (from Settings)'), h('option', { value: 'own' }, "This story's own"));
    let guideDefault = '';
    const paintGuide = () => {
      const own = typeof story.settings?.guidelines === 'string';
      guideSel.value = own ? 'own' : 'default';
      guideIn.readOnly = !own;
      guideIn.style.opacity = own ? '' : '.65';
      guideIn.value = own ? story.settings.guidelines : guideDefault;
      if (!own) guideIn.placeholder = 'The default is empty. Choose "This story\'s own" to write some for this story, or fill in the default in General settings → Storyteller style.';
      else guideIn.placeholder = GUIDE_PLACEHOLDER;
    };
    const saveGuide = async (value) => {
      guideStatus.className = 'sub'; guideStatus.textContent = 'saving…';
      try { await patchSettings({ guidelines: value }); guideStatus.className = 'sub ok'; guideStatus.textContent = '✓ from the next round on'; }
      catch (e) { guideStatus.className = 'sub err'; guideStatus.textContent = '✗ ' + e.message; }
    };
    guideSel.addEventListener('change', async () => {
      if (guideSel.value === 'default' && guideIn.value.trim() && guideIn.value.trim() !== guideDefault
        && !confirm("Go back to the default?\n\nThis story's own text is removed.")) { guideSel.value = 'own'; return; }
      // Its own text starts as a copy of the default.
      await saveGuide(guideSel.value === 'own' ? guideDefault : null);
      paintGuide();
    });
    // Saved while typing: Back on Android can close the dialog without the field ever losing focus.
    const autosave = (field, save) => {
      let timer = null;
      const run = () => { clearTimeout(timer); timer = null; save(field.value.trim()); };
      field.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 600); });
      field.addEventListener('change', () => { if (timer) run(); });
    };
    autosave(guideIn, saveGuide);
    paintGuide();
    if (s.engine === 'minds') api.get('/api/settings/style').then((d) => { guideDefault = d.guidelines || ''; if (guideIn.readOnly) paintGuide(); }).catch(() => {});

    const toggle = (label, hint, checked, onChange) => {
      const cb = h('input', { type: 'checkbox', ...(checked ? { checked: true } : {}) });
      cb.addEventListener('change', () => onChange(cb.checked));
      return h('label', { class: 'opt-row', title: hint }, cb, h('span', {}, label));
    };

    // Context budgets: how much summary/memory the storyteller gets each turn.
    // Bigger = better long-story continuity, more tokens per request.
    const budgets = { recentTurns: 6, digestTokens: 1200, sceneSummaryTokens: 500, retrievedMemoryTokens: 1500, ...(s.budgets || {}) };
    const budgetIn = (key, label, hint, min, max) => {
      const inp = h('input', { type: 'number', min: String(min), max: String(max), value: String(budgets[key]), style: 'width:6em' });
      inp.addEventListener('change', async () => {
        const v = Math.max(min, Math.min(max, Number(inp.value) || budgets[key]));
        inp.value = String(v); budgets[key] = v;
        await patchSettings({ budgets: { ...budgets } });
      });
      return h('label', { class: 'opt-row', title: hint }, inp, h('span', {}, label));
    };
    const budgetBlock = h('details', {},
      h('summary', { class: 'sub' }, 'Context budgets (long-story continuity)'),
      budgetIn('digestTokens', 'story digest tokens', 'Size of the whole-story digest the storyteller always sees. Raise if long stories lose their beginning.', 200, 4000),
      budgetIn('sceneSummaryTokens', 'scene summary tokens', 'Size of the rolling current-scene summary.', 100, 2000),
      budgetIn('retrievedMemoryTokens', 'retrieved memory tokens', 'Budget for memory facts retrieved for the turn.', 200, 6000),
      budgetIn('recentTurns', 'recent raw turns', 'How many of the latest exchanges are passed verbatim (chat-history mode).', 1, 20));

    // NPC minds (major characters): the personality-writing budgets. The seed
    // pass caps its reply at "creation tokens"; the stored personality is then
    // truncated to "max length". Notes have their own per-round cap.
    const npc = { notesTokens: 300, personalityTokens: 800, personalityMaxTokens: 400, ...(s.npcStories || {}) };
    const npcNumIn = (key, label, hint, min, max) => {
      const inp = h('input', { type: 'number', min: String(min), max: String(max), value: String(npc[key]), style: 'width:6em' });
      inp.addEventListener('change', async () => {
        const v = Math.max(min, Math.min(max, Number(inp.value) || npc[key]));
        inp.value = String(v); npc[key] = v;
        await patchSettings({ npcStories: { ...npc } });
      });
      return h('label', { class: 'opt-row', title: hint }, inp, h('span', {}, label));
    };
    const npcBlock = h('details', {},
      h('summary', { class: 'sub' }, 'Major-character minds (personality)'),
      npcNumIn('personalityTokens', 'personality creation tokens', 'Reply-length cap when a major character\'s personality is first written by the AI. Bigger = a richer initial personality, more tokens per seed.', 100, 4000),
      npcNumIn('personalityMaxTokens', 'personality max length (tokens)', 'The AI-written personality is truncated to this many tokens before it is stored. Your own manual edits are never truncated.', 50, 4000),
      npcNumIn('notesTokens', 'private-notes length (tokens)', 'How much of each major character\'s private notes is kept (they rewrite these each round they act).', 50, 4000));

    // Minds engine budgets (docs/10 §8.4, §12).
    // (Not named `minds`: that would hide the minds module, and "⚙ Scenario variables…" below needs it.)
    const mset = { ...(s.minds || {}) };
    const mindsNumIn = (key, label, hint, min, max) => {
      const inp = h('input', { type: 'number', min: String(min), max: String(max), value: String(mset[key] ?? ''), style: 'width:7em' });
      inp.addEventListener('change', async () => {
        const n = Math.round(Number(inp.value));
        const v = Math.max(min, Math.min(max, inp.value.trim() !== '' && Number.isFinite(n) ? n : mset[key]));
        inp.value = String(v); mset[key] = v;
        await patchSettings({ minds: { ...mset } });
      });
      return h('label', { class: 'opt-row', title: hint }, inp, h('span', {}, label));
    };
    // Secret notes (docs/10 §8.6): plans and twists only the narrator reads. Closed at first: they are spoilers.
    const secretsIn = h('textarea', { rows: '6', placeholder: SECRETS_PLACEHOLDER }, mset.narratorNotes || '');
    const secretsStatus = h('span', { class: 'sub' });
    autosave(secretsIn, async (value) => {
      mset.narratorNotes = value;
      secretsStatus.className = 'sub'; secretsStatus.textContent = 'saving…';
      try { await patchSettings({ minds: { ...mset } }); secretsStatus.className = 'sub ok'; secretsStatus.textContent = '✓ from the next round on'; }
      catch (e) { secretsStatus.className = 'sub err'; secretsStatus.textContent = '✗ ' + e.message; }
    });
    const secretsBlock = h('details', { class: 'opt-block' },
      h('summary', { class: 'sub' }, `Secret notes for the narrator${mset.narratorNotes ? ' (written)' : ''} `, helpLink('secret-notes')), secretsIn, secretsStatus);
    const mindsBlock = h('details', { ...(s.engine === 'minds' ? { open: true } : {}) },
      h('summary', { class: 'sub' }, 'Minds engine'),
      h('div', { class: 'row', style: 'gap:8px; flex-wrap:wrap; margin:6px 0' },
        h('button', { class: 'small', onclick: () => { modal.remove(); minds.openScenarioEditor(mindsCtx); } }, '⚙ Scenario variables…'),
        h('button', { class: 'small', onclick: () => { modal.remove(); setAdvanced(!advanced); } }, advanced ? 'Advanced mode: on' : 'Advanced mode: off'),
        helpLink('scenario')),
      mindsNumIn('maxCharactersPerRound', 'characters called per round', 'At most this many characters are asked to act each round (the one spoken to, the spotlighted and newcomers first). The others wait; nothing they perceived is lost.', 1, 12),
      mindsNumIn('characterLogTokens', 'compact a character thread after (tokens)', 'When a character\'s thread grows past this, its oldest half is folded into a first-person recap (a light model does it after the round). Lower = cheaper calls, more summarised memory.', 1000, 128000),
      mindsNumIn('narratorLogTokens', 'compact the narrator thread after (tokens)', 'The same for the narrator\'s thread: its oldest half becomes "the story so far".', 2000, 512000),
      mindsNumIn('characterVerbosity', 'character verbosity (1–5)', 'How much characters say and do, for every focus: the one with the floor, the ones you speak to, the rest of the room, the background. 3 is the default; 1 halves everything, 5 doubles it.', 1, 5),
      mindsNumIn('fadeRounds', 'thoughts fade: one point per (rounds)', 'A thought also loses one point for every this many rounds it doesn\'t come up, so a long conversation (which barely moves the clock) cools down too.', 1, 200),
      mindsNumIn('fadeHours', 'thoughts fade: one point per (in-story hours)', 'A thought loses one point of importance for every this many in-story hours it doesn\'t come up; at 0 it fades from the character\'s mind (you can restore it on their sheet). Agenda items and thoughts of importance 8–10 never fade.', 1, 720),
      // Expectations (docs/11 §5.11): every number that tunes them.
      h('details', { class: 'opt-sub' },
        h('summary', { class: 'sub' }, 'Expectations ', helpLink('expectations')),
        mindsNumIn('expectationSoonRounds', '"soon" ones close after (rounds)', 'An expectation the character foresees "soon" closes unresolved after this many rounds the character takes part in (rounds away, asleep or not called, and lines of a direct conversation, don\'t count). The character is told it never found out.', 1, 100),
        mindsNumIn('expectationTodayRounds', '"today" ones close after (rounds)', 'The same for "today": after this many rounds the character takes part in, or at the next in-story day, whichever comes first. "Later" ones fade by importance like any thought.', 1, 500),
        mindsNumIn('expectationsMax', 'open expectations per character', 'At most this many open at once; a new one pushes out the least important, oldest one.', 1, 20),
        mindsNumIn('expectationsShownFrom', 'shown to the character from confidence', 'Each round a character sees its open expectations from this confidence (1–10). 1 shows all of them, guesses included.', 1, 10),
        mindsNumIn('expectationSurpriseAt', 'a miss is a surprise from confidence', 'A missed expectation held at least this sure (1–10) is a surprise: the character is told it shakes them, and variables with a "surprise" amount move. A hit held at 10 minus this or less surprises too.', 1, 10),
        mindsNumIn('expectationMetRaise', 'a hit strengthens the view behind it by', 'When an expectation comes true, the thought it came from (its basis) gains this much importance (0–5), within the usual limits.', 0, 5),
        mindsNumIn('expectationMissDrop', 'a miss weakens the view behind it by', 'When one plainly doesn\'t come true, its basis loses this much importance (0–5), unless the character judged nobody was to blame (a reason they couldn\'t help, or its own doing).', 0, 5)),
      (() => {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!mset.nameKnowledge;
        cb.addEventListener('change', async () => { mset.nameKnowledge = cb.checked; await patchSettings({ minds: { ...mset } }); refreshSceneHeader(); });
        return h('label', { class: 'opt-row', title: 'On: nobody knows a stranger\'s name until they hear it; people are known by how they look. Off: everyone knows every name (older stories).' },
          cb, h('span', {}, 'names are learned (strangers stay unnamed) '), helpLink('names'));
      })(),
      // Review before applying (docs/10 §10c): an advanced-mode option.
      advanced ? (() => {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!mset.reviewReplies;
        cb.addEventListener('change', async () => { mset.reviewReplies = cb.checked; await patchSettings({ minds: { ...mset } }); });
        return h('label', { class: 'opt-row', title: 'On: each reply waits for you to accept it (edit it first if you like) before the characters, threads and variables learn it. Works while advanced mode is on.' },
          cb, h('span', {}, 'review each reply before it is applied '), helpLink('review'));
      })() : null);

    // Which engine plays this story (docs/10 §4, §13 M8). Minds is the engine; the classic
    // engine and NPC story mode are retired: they keep running the stories that use them.
    const isMinds = s.engine === 'minds';
    const LEGACY = { classic: 'Classic (legacy) — one storyteller, extracted memory', npc_stories: 'NPC story mode (legacy) — characters with narrative notes' };
    const engineHint = h('div', { class: 'sub' });
    let engineBox;
    if (isMinds) {
      engineHint.textContent = 'Minds: a narrator plus a separate mind for every character, with sheets, variables, their own memories and dialogue mode.';
      engineBox = h('div', {}, h('b', {}, 'Minds'));
    } else {
      engineHint.textContent = 'This story runs on a retired engine. It keeps working; new stories use Minds. Switching it to Minds keeps the transcript, but the minds start from here: they don\'t know the story so far.';
      const engineSel = h('select', { onchange: async (e) => {
        if (e.target.value !== 'minds') { await patchSettings({ engine: e.target.value }); return; }
        if (!confirm('Switch this story to the Minds engine?\n\nThe transcript stays, but every mind starts fresh from here: they don\'t know the story so far. You can\'t switch back.')) { e.target.value = s.engine; return; }
        await patchSettings({ engine: 'minds' });
        modal.remove();
        activeTab = 'cast';
        renderDrawer(); refreshSceneHeader(); updateInputPreview();
        showStoryOptions();
      } },
        ...Object.entries(LEGACY).map(([v, l]) => h('option', { value: v, ...((s.engine || 'classic') === v ? { selected: true } : {}) }, l)),
        h('option', { value: 'minds' }, 'Minds — switch this story'));
      engineBox = engineSel;
    }

    const modal = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target.classList.contains('modal-bg')) modal.remove(); } },
      h('div', { class: 'modal' },
        h('div', { class: 'modal-head' }, h('h3', {}, 'Story options'),
          h('button', { class: 'small', title: 'Providers, models, tiers, prompts: the settings for every story. A button there brings you back here.', onclick: () => { modal.remove(); setSettingsReturn(`/play/${storyId}`); location.hash = '/settings'; } }, '⚙ General settings')),
        h('div', { class: 'opt-block' }, h('div', { class: 'sub' }, 'Engine ', helpLink('engine')), engineBox, engineHint),
        h('div', { class: 'opt-block' }, h('div', { class: 'sub' }, 'Storyteller verbosity'), vSlider, vLabel),
        h('div', { class: 'opt-block' }, h('div', { class: 'sub' }, 'Narrator tone'), h('div', { class: 'row', style: 'gap:8px' }, toneIn, toneStatus)),
        isMinds ? h('div', { class: 'opt-block' }, h('div', { class: 'sub' }, 'Style and rules for the narrator ', helpLink('style-rules')), guideSel, guideIn, guideStatus) : null,
        isMinds ? secretsBlock : null,
        // The legacy engines' own options; a Minds story has its own section instead.
        ...(isMinds ? [mindsBlock] : [
          toggle('Adjudicator (dice-decided outcomes)', 'Uncertain, consequential actions are judged by an impartial AI referee and decided by a hidden dice roll. Off = the storyteller decides everything itself.',
            s.adjudicator?.enabled !== false, (on) => patchSettings({ adjudicator: { enabled: on } })),
          toggle('Summary-driven context', 'What the storyteller reads: off = recent chat history; on = summaries + planner-picked memory.',
            !!s.context?.summaryDriven, (on) => patchSettings({ context: { summaryDriven: on } })),
          toggle('Salience system', 'Importance weighting & decay of memory objects.',
            s.salience?.enabled !== false, (on) => patchSettings({ salience: { enabled: on } })),
          budgetBlock,
          npcBlock,
        ]),
        h('button', { class: 'ghost', onclick: () => modal.remove() }, 'Close')));
    document.body.append(modal);
  }
  const optsBtn = h('button', { class: 'ghost small', onclick: showStoryOptions }, '⚙ Story');

  const debugBtn = h('button', { class: 'ghost small' }, debug ? 'Debug: on' : 'Debug: off');
  debugBtn.addEventListener('click', async () => {
    debug = !debug;
    await api.patch(`/api/stories/${storyId}`, { settings: { debug: { showThreads: debug } } });
    debugBtn.textContent = debug ? 'Debug: on' : 'Debug: off';
    renderDrawer();
  });
  const newSceneBtn = h('button', { class: 'ghost small' }, '+ Scene');
  newSceneBtn.addEventListener('click', async () => {
    const title = prompt('New scene title?', '');
    if (title === null) return;
    const r = await api.post(`/api/stories/${storyId}/scenes`, { title });
    sceneLabel.textContent = r.scene?.title || 'Scene';
    addStatus('— new scene —');
  });
  const panelBtn = h('button', { class: 'ghost small', onclick: () => drawer.classList.toggle('open') }, '☰');
  const npcChips = h('div', { class: 'npc-chips' });
  const sceneHeader = h('div', { class: 'scene-header' }, h('span', { class: 'sub present-title' }, 'Present:', story.settings?.engine === 'minds' ? helpLink('cast-bar') : null), npcChips);

  app.replaceChildren(
    topbar(sceneLabel, newSceneBtn, optsBtn, debugBtn, agentBarBtn, panelBtn, h('span', { class: 'row' }, wsDot)),
    agentBar,
    h('div', { class: 'playwrap' }, h('div', { class: 'playmain' }, sceneHeader, firstRunHint(), scrollBox, undoBar, dialogueBar, inputPreview, h('div', { class: 'inputbar' }, h('div', { class: 'input-wrap' }, input, syntaxBtn), h('div', { class: 'btns' }, sendBtn, cancelBtn, rewindBtn))), drawer),
  );

  updateInputPreview();
  let activeNpcIds = new Set();
  // The player character (Minds, docs/11 §2.1): who you play, as the other minds perceive you.
  // Resolves when the form closes (saved, skipped or cancelled).
  function showPlayerForm(pc) {
    return new Promise((resolve) => {
      const field = (label, el, hint) => h('label', { class: 'form-row' }, h('span', { class: 'sub' }, label), el, hint ? h('span', { class: 'hint' }, hint) : null);
      const nameIn = h('input', { type: 'text', value: pc?.name || '', placeholder: 'e.g. Kael' });
      const pronIn = h('input', { type: 'text', value: pc?.pronouns || '', placeholder: 'she/her, he/him, they/them…', list: 'pronoun-list', maxlength: '40' });
      const knownIn = h('input', { type: 'text', value: pc?.knownAs || '', placeholder: 'e.g. the tall stranger in a grey cloak', maxlength: '60' });
      const lookIn = h('textarea', { rows: '2', placeholder: 'What anyone sees at a glance: build, clothes, anything striking.' });
      lookIn.value = pc?.appearance || '';
      const whoIn = h('textarea', { rows: '4', placeholder: 'Optional: who you are, background, what you want. Only the narrator reads this.' });
      whoIn.value = pc?.description || '';
      const err = h('div', { class: 'sub err' });
      const close = (v) => { modal.remove(); resolve(v); };
      const save = h('button', { class: 'primary', onclick: async () => {
        const body = { name: nameIn.value.trim(), pronouns: pronIn.value.trim(), knownAs: knownIn.value.trim(), appearance: lookIn.value.trim(), description: whoIn.value.trim() };
        if (!body.name) { err.textContent = 'Give your character a name.'; return; }
        try {
          if (pc) await api.patch(`/api/stories/${storyId}/minds/${pc.objectId}`, body);
          else await api.post(`/api/stories/${storyId}/minds`, { ...body, isPlayer: true });
          try { localStorage.setItem(LAST_PC_KEY, JSON.stringify(body)); } catch {}
          close('saved');
          refreshSceneHeader();
        } catch (e) { err.textContent = e.message; }
      } }, pc ? 'Save' : 'Play as this character');
      const modal = h('div', { class: 'modal-bg' },
        h('div', { class: 'modal' },
          h('h3', {}, pc ? 'Your character' : 'Who do you play?'),
          h('div', { class: 'sub' }, 'The other characters see your name, pronouns and appearance, so they can tell you apart from everyone else.'),
          field('Name', nameIn),
          field('Pronouns', pronIn),
          h('datalist', { id: 'pronoun-list' }, ...['she/her', 'he/him', 'they/them'].map((v) => h('option', { value: v }))),
          field('Appearance', lookIn),
          field('Others first know you as', knownIn, 'Until someone learns your name, this is what they call you. Empty: taken from your appearance.'),
          field('Who you are', whoIn),
          err,
          h('div', { class: 'row', style: 'gap:8px; justify-content:flex-end; flex-wrap:wrap' },
            pc ? null : h('button', { class: 'ghost', title: 'The narrator creates your character from the premise; you can edit it later from the 🎭 chip.', onclick: () => close('skipped') }, 'Let the narrator decide'),
            pc ? h('button', { class: 'ghost', onclick: () => close('cancelled') }, 'Cancel') : null,
            save)));
      // Android back: leave the form without starting the story (the 🎭 chip opens it again).
      modal.backClose = () => close('cancelled');
      document.body.append(modal);
      nameIn.focus();
      // A new story starts from the character you played last (you can change anything, or start blank).
      if (!pc) {
        const local = () => { try { return JSON.parse(localStorage.getItem(LAST_PC_KEY) || 'null'); } catch { return null; } };
        api.get(`/api/minds/last-player?exclude=${encodeURIComponent(storyId)}`).catch(() => null).then((fromServer) => {
          const last = fromServer && !fromServer.none ? fromServer : local();
          if (!last || !last.name || nameIn.value || lookIn.value) return;
          nameIn.value = last.name || ''; pronIn.value = last.pronouns || ''; knownIn.value = last.knownAs || '';
          lookIn.value = last.appearance || ''; whoIn.value = last.description || '';
          const note = h('div', { class: 'sub prefill-note' },
            `Filled in from your last character${last.storyTitle ? ` (in "${last.storyTitle}")` : ''}: change anything. `,
            h('button', { class: 'link', onclick: () => { for (const el of [nameIn, pronIn, knownIn, lookIn, whoIn]) el.value = ''; note.remove(); nameIn.focus(); } }, 'Start blank'));
          modal.querySelector('h3')?.after(note);
        }).catch(() => {});
      }
    });
  }


  async function refreshSceneHeader() {
    // Minds engine: the scene's present characters, each its own mind (tooltip: what you can see of them).
    if (story.settings?.engine === 'minds') {
      let view = { characters: [] };
      let st = null;
      try { [view, st] = await Promise.all([api.get(`/api/stories/${storyId}/minds`), api.get(`/api/stories/${storyId}`)]); } catch {}
      const present = new Set(st?.scene?.activeNpcIds || []);
      const pc = view.characters.find((c) => c.isPlayer);
      const here = view.characters.filter((c) => present.has(c.objectId) && !c.isPlayer);
      activeNpcIds = new Set(here.map((c) => c.objectId));
      const tip = (c) => [c.pronouns ? `(${c.pronouns})` : '', c.appearance, c.state ? `State: ${c.state}` : '', ...c.variables.map((v) => `${v.label}: ${v.display}`)].filter(Boolean).join('\n');
      npcChips.replaceChildren(
        pc
          ? h('button', { class: 'chip pc', title: `${tip(pc)}\n\nTap for your sheet.`, onclick: () => minds.openCharacterCard(mindsCtx, pc.objectId) }, `🎭 ${pc.name}`)
          : h('button', { class: 'chip pc missing', title: 'Who do you play? Without a character the others can\'t tell you apart from anyone else (the narrator fills one in if you don\'t).', onclick: () => showPlayerForm(null) }, '🎭 set your character'),
        ...(here.length
          ? here.map((c) => h('button', { class: `chip${forced.has(c.objectId) || floor.has(c.objectId) ? ' forced' : ''}`, title: `${tip(c)}\n\nTap: their card, Talk, Act next round.`, onclick: () => minds.openCharacterCard(mindsCtx, c.objectId) },
              `${dialogue?.partner === c.objectId ? '💬 ' : ''}${c.awareness === 'asleep' ? '💤 ' : c.awareness === 'unconscious' ? '😵 ' : ''}${c.name}${marks(c.objectId)}`))
          : [h('span', { class: 'sub' }, 'nobody else here yet')]),
        h('span', { class: 'spacer' }),
        h('button', { class: `chip adv${advanced ? ' on' : ''}`, title: 'Advanced mode: see and edit everything (spoilers)', onclick: () => setAdvanced(!advanced) }, advanced ? '🔍 Advanced: on' : '🔍 Advanced'),
      );
      return;
    }
    let agents = [];
    try { agents = await api.get(`/api/stories/${storyId}/agents`); } catch {}
    const active = agents.filter((a) => a.role === 'npc' && a.state === 'active' && a.npc);
    activeNpcIds = new Set(active.map((a) => a.npcObjectId));
    // The player's own character: a chip to its dossier, or the intake interview.
    const pcId = story.settings?.playerObjectId;
    let pcChip;
    if (pcId) {
      let name = 'You';
      try { name = (await api.get(`/api/memory/objects/${pcId}?scope=player`))?.name || 'You'; } catch {}
      pcChip = h('button', { class: 'chip pc', onclick: () => showDossier(pcId) }, `🎭 ${name}`);
    } else {
      pcChip = h('button', { class: 'chip pc', title: 'A short interview (max 3 questions) creates your character sheet' , onclick: openCharacterCreator }, '🎭 create your character');
    }
    // Manual "add major character": type a name, the engine finds-or-creates
    // the character and promotes it — no trip through the memory browser.
    const addChip = h('button', { class: 'chip', title: 'Make a character a major character (own mind & voice). New names are created on the spot; their description is filled from the story by an AI.', onclick: async () => {
      const name = prompt('Character name to make major?', '');
      if (!name || !name.trim()) return;
      try { await api.post(`/api/stories/${storyId}/npcs/enter`, { name: name.trim() }); addStatus(`— ${name.trim()} is now a major character —`); }
      catch (e) { alert('could not add: ' + e.message); }
      refreshSceneHeader(); renderDrawer();
    } }, '+');
    npcChips.replaceChildren(
      pcChip,
      ...(active.length ? active.map((a) => h('button', { class: 'chip', onclick: () => showDossier(a.npcObjectId) }, a.npc)) : [h('span', { class: 'sub' }, 'no major characters yet')]),
      addChip,
    );
  }

  // Player dossier interview: 1–3 rounds of Q&A on its own AI thread.
  // Nothing is lost when a request fails: an answer joins the history only once
  // the server took it; the question and your answer stay on screen with
  // "Try again"; progress is kept in this browser, so Cancel or a reload resumes.
  function openCharacterCreator() {
    const KEY = `prpg.interview.${storyId}`;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
    let exchanges = Array.isArray(saved?.exchanges) ? saved.exchanges : []; // answered and accepted
    let currentQ = typeof saved?.question === 'string' ? saved.question : '';
    let lastAttempt = null; // what the failed request sent, for "Try again"
    const qEl = h('div', { class: 'mem-summary', style: 'padding:0' }, currentQ || 'The interviewer is thinking…');
    const aEl = h('textarea', { rows: '3', placeholder: 'Your answer…' });
    aEl.value = typeof saved?.draft === 'string' ? saved.draft : '';
    const status = h('span', { class: 'sub' });
    const nextBtn = h('button', { class: 'primary', disabled: true }, 'Answer');
    const retryBtn = h('button', { style: 'display:none' }, '↻ Try again');
    const restartBtn = h('button', { class: 'link', title: 'Forget these answers and start the interview again' }, 'start over');
    const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ exchanges, question: currentQ, draft: aEl.value })); } catch {} };
    const forget = () => { try { localStorage.removeItem(KEY); } catch {} };
    aEl.addEventListener('input', keep);
    let pending = null; // AbortController for the in-flight interview request
    const cancel = () => { if (pending) pending.abort(new DOMException('cancelled', 'AbortError')); keep(); modal.remove(); };
    const modal = h('div', { class: 'modal-bg' },
      h('div', { class: 'modal' },
        h('h3', {}, 'Who are you?'),
        exchanges.length ? h('div', { class: 'sub' }, `${exchanges.length} answer${exchanges.length > 1 ? 's' : ''} kept from before.`) : null,
        qEl, aEl,
        h('div', { class: 'row', style: 'gap:10px; flex-wrap:wrap; align-items:center' }, nextBtn, retryBtn, h('button', { class: 'ghost', onclick: cancel }, 'Cancel'), restartBtn, status)));
    async function ask(attempt) {
      lastAttempt = attempt;
      nextBtn.disabled = true; retryBtn.style.display = 'none';
      status.textContent = 'the interviewer is thinking…';
      // The dossier reply can be slow; abort rather than hang forever, and let
      // Cancel abort it immediately (the server stops generating when we do).
      pending = new AbortController();
      const timeout = setTimeout(() => pending.abort(new DOMException('timeout', 'AbortError')), 90_000);
      try {
        const r = await api.post(`/api/stories/${storyId}/player/interview`, { exchanges: attempt }, { signal: pending.signal });
        if (r.done) {
          forget();
          modal.remove();
          story.settings = { ...(story.settings || {}), playerObjectId: r.objectId };
          addStatus(`(character created: ${r.name})`);
          refreshSceneHeader(); renderDrawer();
          showDossier(r.objectId);
          return;
        }
        exchanges = attempt; // accepted: now it is history
        currentQ = r.question;
        qEl.textContent = r.question;
        aEl.value = '';
        keep();
        status.textContent = `question ${r.round} of ${r.maxRounds}`;
        aEl.focus();
      } catch (e) {
        // Nothing is lost: the question and your answer stay; "Try again" sends the same thing.
        status.textContent = e.name === 'AbortError' ? '✗ stopped (timeout or cancel)' : `✗ ${e.message}`;
        retryBtn.style.display = '';
        keep();
      } finally {
        clearTimeout(timeout); pending = null;
        nextBtn.disabled = !currentQ;
      }
    }
    nextBtn.addEventListener('click', () => {
      if (!currentQ || !aEl.value.trim()) return;
      ask([...exchanges, { question: currentQ, answer: aEl.value.trim() }]);
    });
    retryBtn.addEventListener('click', () => ask(lastAttempt ?? exchanges));
    restartBtn.addEventListener('click', () => {
      if (!confirm('Forget your answers and start the interview again?')) return;
      if (pending) pending.abort(new DOMException('cancelled', 'AbortError'));
      exchanges = []; currentQ = ''; aEl.value = ''; forget();
      qEl.textContent = 'The interviewer is thinking…';
      ask([]);
    });
    document.body.append(modal);
    // Resume where it stopped: a question already on screen waits for its answer.
    if (currentQ) { nextBtn.disabled = false; status.textContent = 'continuing where you left off'; aEl.focus(); }
    else ask(exchanges);
  }

  // Character/object dossier: the full fact sheet with sorting and filtering
  // by tier, visibility level and category — plus (debug) what this NPC KNOWS
  // about the world, straight from the recorded knowledge links.
  // The dossier modal currently on screen, if any — so a finished rebuild
  // (memory.updated / npc.profile.updated) can refresh it in place.
  let openDossier = null; // { oid, reopen }
  function refreshDossierIfOpen(objectIds) {
    if (openDossier && (!objectIds || objectIds.includes(openDossier.oid))) openDossier.reopen();
  }

  async function showDossier(oid) {
    const scope = debug ? 'storyteller' : 'player';
    let view;
    try { view = await api.get(`/api/memory/objects/${oid}?scope=${scope}&maxFacts=500`); } catch { return; }
    const facts = (view?.facts) || [];
    let profile = null;
    try { profile = (await api.get(`/api/stories/${storyId}/npc-profiles`)).find((p) => p.objectId === oid) || null; } catch {}
    let knowledge = null;
    try {
      const k = await api.get(`/api/stories/${storyId}/npcs/${oid}/knowledge`);
      if (k.available && k.world?.length) knowledge = k.world;
    } catch {}

    const TIER_ORD = { major: 0, mid: 1, minor: 2 };
    const LVL_ORD = { visible: 0, known: 1, secret: 2, hidden: 3 };
    const LEVELS = ['visible', 'known', 'secret', 'hidden'];
    const TIERS = ['major', 'mid', 'minor'];
    const cats = [...new Set(facts.map((f) => f.category))].sort();
    const active = { tier: new Set(), lvl: new Set(), cat: new Set() }; // empty set = no filter
    let sortBy = 'tier';
    const sel = (values, val) => h('select', {}, ...values.map((v) => h('option', { value: v, ...(v === val ? { selected: true } : {}) }, v)));

    // One fact row: display with ✎/× controls; ✎ swaps to an inline editor.
    function factRow(f) {
      const row = h('div', { class: 'fact' });
      function show() {
        row.replaceChildren(
          h('span', { class: `lvl ${f.detailLevel}` }, f.detailLevel),
          h('span', { class: `tier ${f.tier || 'mid'}` }, f.tier || 'mid'),
          h('span', { class: 'fcat' }, f.category + (f.subcategory ? '/' + f.subcategory : '')),
          h('span', {}, f.content),
          h('button', { class: 'link', title: 'edit this fact', onclick: edit }, '✎'),
          h('button', { class: 'link', title: 'delete this fact', onclick: del }, '×'));
      }
      function del() {
        if (!confirm('Delete this fact?')) return;
        api.del(`/api/memory/facts/${f.id}`)
          .then(() => { facts.splice(facts.indexOf(f), 1); renderList(); })
          .catch((e) => alert('delete failed: ' + e.message));
      }
      function edit() {
        const content = h('textarea', { rows: '2', style: 'flex:1 1 100%' }); content.value = f.content;
        const cat = h('input', { value: f.category, style: 'width:9em' });
        const lvl = sel(LEVELS, f.detailLevel);
        const tier = sel(TIERS, f.tier || 'mid');
        row.replaceChildren(content, h('div', { class: 'row', style: 'gap:6px' }, cat, lvl, tier,
          h('button', { class: 'link', onclick: async () => {
            try {
              const updated = await api.patch(`/api/memory/facts/${f.id}`, { content: content.value, category: cat.value.trim() || f.category, detailLevel: lvl.value, tier: tier.value });
              Object.assign(f, updated); renderList();
            } catch (e) { alert('save failed: ' + e.message); }
          } }, 'save'),
          h('button', { class: 'link', onclick: show }, 'cancel')));
      }
      show();
      return row;
    }

    const list = h('div', { class: 'dossier-list' });
    function renderList() {
      const kept = facts.filter((f) =>
        (!active.tier.size || active.tier.has(f.tier || 'mid')) &&
        (!active.lvl.size || active.lvl.has(f.detailLevel)) &&
        (!active.cat.size || active.cat.has(f.category)));
      const t = (f) => TIER_ORD[f.tier || 'mid'] ?? 1;
      const l = (f) => LVL_ORD[f.detailLevel] ?? 0;
      kept.sort((a, b) =>
        sortBy === 'category' ? a.category.localeCompare(b.category) || t(a) - t(b)
        : sortBy === 'level' ? l(a) - l(b) || t(a) - t(b)
        : t(a) - t(b) || a.category.localeCompare(b.category));
      list.replaceChildren(
        h('div', { class: 'sub' }, `${kept.length} of ${facts.length} fact${facts.length === 1 ? '' : 's'}`),
        ...(kept.length ? kept.map(factRow) : [h('div', { class: 'empty' }, facts.length ? 'Nothing matches the filters.' : 'Nothing known yet.')]));
    }
    function chipRow(values, key) {
      return h('div', { class: 'filter-row' }, ...values.map((v) => {
        const b = h('button', { class: 'chip filter-chip' }, v);
        b.addEventListener('click', () => { active[key].has(v) ? active[key].delete(v) : active[key].add(v); b.classList.toggle('sel'); renderList(); });
        return b;
      }));
    }
    const sortSel = h('select', { class: 'dossier-sort', onchange: (e) => { sortBy = e.target.value; renderList(); } },
      ...[['tier', 'sort: importance'], ['category', 'sort: category'], ['level', 'sort: visibility']].map(([v, lbl]) => h('option', { value: v }, lbl)));
    renderList();

    // Add a fact by hand.
    const addContent = h('textarea', { rows: '2', placeholder: 'New fact…' });
    const addCat = h('input', { value: 'personality', style: 'width:9em', title: 'category' });
    const addLvl = sel(LEVELS, 'known');
    const addTier = sel(TIERS, 'mid');
    const addForm = h('details', { class: 'quickadd' }, h('summary', {}, '+ Add fact'), addContent,
      h('div', { class: 'row', style: 'gap:6px' }, addCat, addLvl, addTier,
        h('button', { class: 'link', onclick: async () => {
          if (!addContent.value.trim()) return;
          try {
            const created = await api.post(`/api/memory/objects/${oid}/facts`, { content: addContent.value.trim(), category: addCat.value.trim() || 'notes', detailLevel: addLvl.value, tier: addTier.value });
            facts.push(created); addContent.value = ''; renderList();
          } catch (e) { alert('add failed: ' + e.message); }
        } }, 'add')));

    // Prose portrait: the storyteller's description preserved near-verbatim
    // (built by ⟳ rebuild), editable — this is where the richness lives that
    // atomic facts can't hold.
    const portraitTa = h('textarea', { rows: '5', placeholder: '(no portrait yet — press "⟳ rebuild from story" to write one from the story text)' });
    portraitTa.value = profile?.personality || '';
    const portraitStatus = h('span', { class: 'sub' });
    const portraitBlock = h('div', {},
      h('div', { class: 'mem-type' }, 'Portrait (prose — editable)'), portraitTa,
      h('div', { class: 'row', style: 'gap:8px' },
        h('button', { class: 'link', onclick: async () => {
          portraitStatus.textContent = 'saving…';
          try { await api.put(`/api/npc-profiles/${oid}`, { personality: portraitTa.value }); portraitStatus.className = 'sub ok'; portraitStatus.textContent = '✓'; }
          catch (e) { portraitStatus.className = 'sub err'; portraitStatus.textContent = '✗ ' + e.message; }
        } }, 'save portrait'), portraitStatus));

    // Rebuild: a focused AI pass re-reads the recent story text and rewrites
    // this character's portrait + fact sheet. The modal refreshes itself when
    // the background job finishes (memory.updated / npc.profile.updated).
    const rebuildBtn = h('button', { class: 'link', title: 'Re-read the recent story text and rebuild this character\'s portrait and fact sheet. Runs in the background; the dossier refreshes when done.' }, '⟳ rebuild from story');
    rebuildBtn.addEventListener('click', async () => {
      rebuildBtn.textContent = '⟳ rebuilding…'; rebuildBtn.disabled = true;
      try { await api.post(`/api/stories/${storyId}/npcs/${oid}/rebuild`); }
      catch (e) { alert('rebuild failed: ' + e.message); rebuildBtn.textContent = '⟳ rebuild from story'; rebuildBtn.disabled = false; }
    });

    // Summary: one-line description, edited via a simple prompt.
    const summaryEl = h('div', { class: 'mem-summary' }, view?.summary || '(no summary)');
    const summaryEdit = h('button', { class: 'link', title: 'edit the one-line summary', onclick: async () => {
      const next = prompt('Character summary:', view?.summary || '');
      if (next === null) return;
      try { await api.patch(`/api/memory/objects/${oid}`, { summary: next }); view.summary = next; summaryEl.textContent = next || '(no summary)'; }
      catch (e) { alert('save failed: ' + e.message); }
    } }, '✎');

    // NPC Story Mode: a jump from this character's memories (the dossier) to its
    // mind — personality & private notes — in the NPC minds drawer tab.
    const mindLink = story.settings?.npcStories?.enabled
      ? h('button', { class: 'link', title: 'Open this character\'s mind (personality & private notes) in the NPC minds panel', onclick: () => openMind(oid) }, '🧠 mind')
      : null;

    const close = () => { openDossier = null; modal.remove(); };
    const modal = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target.classList.contains('modal-bg')) close(); } },
      h('div', { class: 'modal dossier' },
        h('h3', {}, view?.name || 'Unknown', ' ', rebuildBtn, mindLink ? ' ' : null, mindLink),
        h('div', { class: 'row', style: 'gap:6px' }, summaryEl, summaryEdit),
        portraitBlock,
        facts.length ? h('div', { class: 'filter-bar' }, chipRow(['major', 'mid', 'minor'], 'tier'), chipRow(['visible', 'known', 'secret', 'hidden'], 'lvl'), cats.length > 1 ? chipRow(cats, 'cat') : null, sortSel) : null,
        list,
        addForm,
        knowledge ? h('div', { class: 'knows' },
          h('div', { class: 'mem-type' }, `What ${view?.name || 'they'} knows about the world`),
          ...knowledge.map((k) => h('div', { class: 'fact' },
            h('span', { class: `tier ${k.tier || 'mid'}` }, k.tier || 'mid'),
            h('span', { class: 'fcat' }, k.objectName),
            h('span', {}, k.content + (k.distorted ? '  ⚠ believes a distortion' : '')))) ) : null,
        h('button', { class: 'ghost', onclick: close }, 'Close')));
    openDossier = { oid, reopen: () => { modal.remove(); showDossier(oid); } };
    document.body.append(modal);
  }

  // Streaming scroll policy: never yank the view away while the player is
  // reading. We scroll programmatically only (a) once when a reply starts, so
  // its first line is on screen, and (b) while `follow` is on — i.e. the
  // reader put themselves at the bottom. Scrolling up during a stream turns
  // follow off; scrolling back to the bottom turns it on again.
  // The live player bubble + turn id of the in-flight turn, so its two bubbles
  // gain edit/delete controls the moment the turn completes (not only on reload).
  // Declared here (before redrawTranscript, which references it) to stay clear
  // of the temporal dead zone.
  let pendingPlayerBubble = null, pendingPlayerText = '', currentTurnId = null;
  let follow = true;
  let progScrollAt = 0; // ignore the scroll events our own scrolls fire
  const nearBottom = () => scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 48;
  const scrollDown = (force) => {
    if (!force && !follow) return;
    progScrollAt = Date.now();
    scrollBox.scrollTop = scrollBox.scrollHeight;
  };
  scrollBox.addEventListener('scroll', () => { if (Date.now() - progScrollAt < 250) return; follow = nearBottom(); });
  // Show the START of a new streamed reply once, then stop auto-following so
  // the player can read it from the top while tokens keep arriving below.
  const showReplyStart = (bubble) => {
    progScrollAt = Date.now();
    bubble.scrollIntoView({ block: 'start' });
    follow = false;
  };
  const addBubble = (cls, text) => { const b = h('div', { class: `bubble ${cls}` }, text); transcript.append(b); scrollDown(); return b; };
  const addStatus = (t) => { transcript.append(h('div', { class: 'status-line' }, t)); scrollDown(); };
  // The turn's progress ("the narrator is writing…"): one live line, replaced by
  // each new stage and gone when the turn ends — it never piles up in the chat.
  let liveStage = null;
  const showStage = (t) => {
    if (!liveStage) liveStage = h('div', { class: 'status-line live' });
    liveStage.textContent = t;
    transcript.append(liveStage); // (re)placed at the bottom
    scrollDown();
  };
  const clearStage = () => { liveStage?.remove(); liveStage = null; };

  // Feature: copy/edit/delete ANY past message. Each transcript bubble carries
  // ⧉/✎/× controls; edit/delete are bound to its turn + field (player input or
  // narration). Memory is left untouched server-side; later story flow may shift
  // (accepted). A bubble whose sibling is also emptied drops the whole turn.
  function messageBubble(cls, text, turnId, field, opts = {}) {
    const b = h('div', { class: `bubble ${cls}`, 'data-turn': turnId });
    const textEl = h('span', { class: 'msg-text' }, text);
    const copyBtn = h('button', { class: 'link', title: 'copy this message' }, '⧉');
    copyBtn.addEventListener('click', async () => {
      const ok = await copyToClipboard(textEl.textContent);
      copyBtn.textContent = ok ? '✓' : '✗';
      setTimeout(() => (copyBtn.textContent = '⧉'), 1000);
    });
    const tools = h('div', { class: 'msg-tools' },
      copyBtn,
      h('button', { class: 'link', title: 'edit this message', onclick: () => editMessage(b, textEl, turnId, field, cls) }, '✎'),
      h('button', { class: 'link danger', title: 'delete this message', onclick: () => deleteMessage(b, turnId, field) }, '×'));
    // ↻ on every AI answer: write it again (an earlier one takes the later turns with it; no branching yet).
    if (field === 'narration') {
      const redoable = opts.redoable !== false;
      tools.append(h('button', {
        class: 'link regen-tool',
        title: redoable ? 'Write this reply again' : 'Too far back to write again (only recent replies can be redone)',
        disabled: redoable ? null : true,
        onclick: () => regenerate(turnId),
      }, '↻'));
      // Branch: a separate copy of the story up to this reply (docs/10 §10e).
      if (story.settings?.engine === 'minds') {
        tools.append(h('button', {
          class: 'link branch-tool',
          title: opts.branchable !== false ? 'Branch from here: a separate copy of the story up to this reply' : 'This round is from before every round was saved: it can\'t be branched',
          disabled: opts.branchable !== false ? null : true,
          onclick: () => branchFrom(turnId),
        }, '🌿'));
      }
    }
    b.append(textEl, tools);
    return b;
  }
  async function branchFrom(turnId) {
    if (busy) { addStatus('(the storyteller is still working — wait or press Stop)'); return; }
    if (!confirm('Branch from here?\n\nA separate copy of the story up to this reply is made and opened. This story stays exactly as it is.')) return;
    try {
      const r = await api.post(`/api/stories/${storyId}/turns/${turnId}/branch`);
      location.hash = `/play/${r.id}`;
    } catch (e) { alert('could not branch: ' + e.message); }
  }
  function editMessage(bubble, textEl, turnId, field, cls) {
    const ta = h('textarea', { rows: '4' }); ta.value = textEl.textContent;
    const saveB = h('button', { class: 'link' }, 'save');
    const cancelB = h('button', { class: 'link' }, 'cancel');
    // A roomy, full-width editor — the display bubble shrinks to its text, which
    // is far too small for editing longer messages.
    const form = h('div', { class: `bubble ${cls} msg-editing`, 'data-turn': turnId }, ta, h('div', { class: 'row', style: 'gap:8px; margin-top:6px' }, saveB, cancelB));
    bubble.replaceWith(form);
    // Grow to fit the existing content (capped), so long messages open usable.
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 480) + 'px';
    ta.focus();
    cancelB.addEventListener('click', () => form.replaceWith(bubble));
    saveB.addEventListener('click', async () => {
      saveB.disabled = true;
      // Your last message in a Minds story: edit and resend (the AIs answer the new words; ↶ Revert brings back the old).
      if (story.settings?.engine === 'minds' && field === 'playerInput' && lastTurn?.id === turnId && (lastTurn.status === 'complete' || lastTurn.status === 'review')) {
        if (busy) { saveB.disabled = false; return; }
        try {
          await api.post(`/api/stories/${storyId}/rewind`, { turnId });
          await redrawTranscript();
          submitText(ta.value.trim(), false);
        } catch (e) { alert('resend failed: ' + e.message); saveB.disabled = false; }
        return;
      }
      // The last reply of a Minds story: everyone learns the edited version (a light model updates the round).
      // (A reply waiting for review only changes its text: ✓ Accept applies it as edited.)
      const replay = story.settings?.engine === 'minds' && field === 'narration' && lastTurn?.id === turnId && lastTurn.status !== 'review';
      if (replay) saveB.textContent = 'updating the story…';
      try {
        const r = await api.patch(`/api/stories/${storyId}/turns/${turnId}`, { [field]: ta.value });
        if (r.deleted) { form.remove(); refreshUndo(); return; }
        if (r.recommitted) { await redrawTranscript(); renderDrawer(); refreshSceneHeader(); if (!r.ok) addStatus(`(${r.error})`); return; }
        textEl.textContent = ta.value;
        form.replaceWith(bubble);
        refreshUndo();
      } catch (e) { alert('save failed: ' + e.message); saveB.disabled = false; }
    });
  }
  async function deleteMessage(bubble, turnId, field) {
    const isMinds = story.settings?.engine === 'minds';
    // The last exchange in a Minds story: really undone, as if it never happened (↶ Revert brings it back).
    if (isMinds && lastTurn?.id === turnId && lastTurn.status === 'review') {
      if (busy) { addStatus('(the storyteller is still working — wait or press Stop)'); return; }
      if (!confirm('Remove this exchange?\n\nThe reply was never applied, so nothing else changes; your message goes back in the box.')) return;
      try {
        const r = await api.post(`/api/stories/${storyId}/rewind`, { turnId, action: 'remove' });
        await redrawTranscript();
        if (r.playerInput && !input.value.trim()) { input.value = r.playerInput; input.dispatchEvent(new Event('input')); }
      } catch (e) { alert('remove failed: ' + e.message); }
      return;
    }
    if (isMinds && lastTurn?.id === turnId && lastTurn.status === 'complete') {
      if (busy) { addStatus('(the storyteller is still working — wait or press Stop)'); return; }
      if (!confirm('Remove the last exchange?\n\nEverything it changed (memories, thoughts, variables) is undone too. You can bring it back with ↶ Revert.')) return;
      try { await api.post(`/api/stories/${storyId}/rewind`, { turnId, action: 'remove' }); await redrawTranscript(); renderDrawer(); refreshSceneHeader(); }
      catch (e) { alert('remove failed: ' + e.message); }
      return;
    }
    const msg = isMinds
      ? 'Remove this message from the transcript?\n\nThe characters still remember it (only the last exchange can be undone completely). ↶ Revert brings it back.'
      : 'Delete this message? Memory is unaffected; later story flow may shift.';
    if (!confirm(msg)) return;
    try { await api.patch(`/api/stories/${storyId}/turns/${turnId}`, { [field]: '' }); bubble.remove(); refreshUndo(); }
    catch (e) { alert('delete failed: ' + e.message); }
  }

  /** Show ↶ Revert when the last destructive action can be undone. */
  async function refreshUndo() {
    let info = null;
    try { info = await api.get(`/api/stories/${storyId}/undo`); } catch {}
    if (!info || info.none || busy) { undoBar.style.display = 'none'; return; }
    undoBtn.textContent = `↶ Revert: ${info.label}`;
    undoBar.style.display = '';
  }
  undoBtn.addEventListener('click', async () => {
    if (busy) return;
    undoBtn.disabled = true;
    try {
      await api.post(`/api/stories/${storyId}/undo`, {});
      await redrawTranscript();
      // A message Edit put back in the box is in the story again.
      if (lastTurn?.playerInput && input.value.trim() === lastTurn.playerInput.trim()) { input.value = ''; input.dispatchEvent(new Event('input')); }
      renderDrawer(); refreshSceneHeader();
    } catch (e) { addStatus(`(revert failed: ${e.message})`); }
    undoBtn.disabled = false;
    refreshUndo();
  });

  // The story's last turn as this page knows it: Edit and Retry name it, so the
  // server can refuse when the story has moved on (never undo an earlier turn by mistake).
  let lastTurn = null; // { id, status, playerInput }

  /**
   * A background job gave up (a mind that couldn't be written, a memory not summarised): one calm line with
   * Retry now and the details on demand. Gone when it succeeds or your next message goes out.
   */
  async function jobFailedNotice(m) {
    const err = String(m.error || 'unknown error');
    const reason = /429|rate.?limit|overload|busy|upstream|503/i.test(err) ? 'the provider is busy'
      : /empty reply/i.test(err) ? 'the model returned nothing'
      : /timeout/i.test(err) ? 'the provider took too long'
      : err.length > 80 ? `${err.slice(0, 80)}…` : err;
    let what;
    if (m.type === 'minds_seed') {
      let who = 'A character';
      try { who = (await api.get(`/api/stories/${storyId}/minds`)).characters.find((c) => c.objectId === m.objectId)?.name || who; } catch {}
      what = `${who.charAt(0).toUpperCase() + who.slice(1)}'s mind isn't written yet (${reason}). It is tried again next round.`;
      transcript.querySelectorAll(`.job-notice[data-object="${m.objectId}"]`).forEach((el) => el.remove());
    } else if (m.type === 'minds_compact') what = `A long memory couldn't be summarised yet (${reason}). It is tried again after a later round.`;
    else what = `A background task (${m.type}) failed (${reason}). Play continues.`;
    const details = h('pre', { class: 'thread-payload gone' }, err);
    const status = h('span', { class: 'sub' });
    const retryB = h('button', { class: 'link', onclick: async () => {
      retryB.disabled = true;
      try { await api.post(`/api/stories/${storyId}/jobs/${m.jobId}/retry`); status.textContent = 'trying again…'; }
      catch (e2) { status.textContent = e2.message; retryB.disabled = false; }
    } }, '↻ Retry now');
    const note = h('div', { class: 'job-notice', 'data-job': m.jobId, ...(m.objectId ? { 'data-object': m.objectId } : {}) },
      h('span', {}, '⚠ ', what, ' '), retryB, h('button', { class: 'link', onclick: () => details.classList.toggle('gone') }, 'details'), status, details);
    transcript.append(note);
    scrollDown();
  }

  // Review before applying (docs/10 §10c): advanced mode with the story's switch on. The server holds the round
  // after the narrator writes; ✓ Accept applies it, with any edit made to the reply first.
  const wantReview = () => story.settings?.engine === 'minds' && advanced && !!story.settings?.minds?.reviewReplies;
  function reviewBar(turnId) {
    const acceptB = h('button', { class: 'small primary', title: 'Apply this reply: the characters, threads and variables learn it as it reads now' }, '✓ Accept');
    const bar = h('div', { class: 'review-bar', 'data-turn': turnId },
      h('span', { class: 'sub' }, 'Waiting for you: nobody has learned this reply yet. ✎ to change it first, ↻ to write it again.'),
      acceptB, helpLink('review'));
    acceptB.addEventListener('click', async () => {
      if (busy) return;
      // An edit still open in the transcript goes in with the accept.
      const open = transcript.querySelector('.msg-editing textarea');
      const narration = open && open.closest('.msg-editing')?.dataset.turn === turnId ? open.value : undefined;
      acceptB.disabled = true; setBusy(true); showStage('applying the reply…');
      try {
        await api.post(`/api/stories/${storyId}/turns/${turnId}/accept`, narration !== undefined ? { narration } : {});
        clearStage(); setBusy(false);
        await redrawTranscript(); renderDrawer(); refreshSceneHeader();
      } catch (e) { clearStage(); setBusy(false); acceptB.disabled = false; addStatus(`(accept failed — ${e.message})`); }
    });
    return bar;
  }

  /** A failed or stopped attempt: say so, and offer to try again or drop it. */
  function failedNotice(turnId, text) {
    const retryB = h('button', { class: 'small primary', onclick: () => regenerate(turnId, { ask: false }) }, '↻ Retry');
    const discardB = h('button', { class: 'small ghost', title: 'Drop this attempt; your message goes back in the box', onclick: () => discardAttempt(turnId) }, 'Discard');
    const b = h('div', { class: 'bubble error', 'data-turn': turnId }, h('div', {}, text), h('div', { class: 'row', style: 'gap:8px; margin-top:6px' }, retryB, discardB));
    transcript.append(b);
    scrollDown();
    return b;
  }

  /**
   * ↻ Regenerate a reply: the server undoes that turn (and every later one) and runs it again with the same
   * message. The replaced replies are not kept (branching is a later feature).
   */
  function regenerate(turnId, { ask = true } = {}) {
    if (busy) { addStatus('(the storyteller is still working — wait or press Stop)'); return; }
    if (!wsOpen()) { addStatus('(not connected — tap the status dot for details)'); return; }
    const all = [...transcript.children];
    const first = all.findIndex((el) => el.dataset?.turn === turnId);
    if (first < 0) return;
    const later = new Set(all.slice(first).map((el) => el.dataset?.turn).filter((id) => id && id !== turnId));
    if (ask && !confirm(later.size
      ? `Write this reply again?\n\nThe ${later.size} later turn${later.size > 1 ? 's' : ''} after it ${later.size > 1 ? 'are' : 'is'} removed too, and the story continues from the new reply. Nothing replaced is kept: to keep it, 🌿 branch first.`
      : 'Write this reply again?\n\nThe current reply is replaced by a new one (it is not kept).')) return;
    const text = transcript.querySelector(`.bubble.player[data-turn="${turnId}"] .msg-text`)?.textContent
      ?? transcript.querySelector(`.bubble.player[data-turn="${turnId}"]`)?.firstChild?.textContent ?? '';
    for (const el of all.slice(first)) el.remove();
    clearStage();
    if (text && input.value.trim() === text.trim()) { clearInput(); updateInputPreview(); }
    currentTurnId = null;
    pendingPlayerBubble = text ? addBubble('player', text) : null;
    pendingPlayerText = text;
    lastInput = text;
    setBusy(true);
    resetAgentStatus();
    ws.send(JSON.stringify({ t: 'turn.retry', storyId, turnId, ...(lastTurn ? { lastTurnId: lastTurn.id } : {}), ...(wantReview() ? { review: true } : {}) }));
  }

  /** Drop a failed attempt (its message goes back in the box). */
  async function discardAttempt(turnId) {
    try {
      const r = await api.post(`/api/stories/${storyId}/rewind`, { turnId });
      await redrawTranscript();
      if (r.playerInput && !input.value.trim()) { input.value = r.playerInput; input.dispatchEvent(new Event('input')); }
    } catch (e) {
      addStatus(`(${e.message})`);
      await redrawTranscript();
    }
  }

  // Load (or reload, after a rewind) the transcript from the server.
  let turnCount = 0;
  let redrawGen = 0;
  async function redrawTranscript() {
    // Redraws can overlap (an action's own and the server event's): only the latest one renders.
    const gen = ++redrawGen;
    try {
      const turns = await api.get(`/api/stories/${storyId}/turns?limit=5000`);
      if (gen !== redrawGen) return;
      transcript.replaceChildren();
      pendingPlayerBubble = null;
      turnCount = turns.length;
      for (const t of turns) {
        const failed = t.status !== 'complete' && t.status !== 'review';
        if (t.playerInput) {
          const b = messageBubble('player', t.playerInput, t.id, 'playerInput');
          if (failed) b.classList.add('failed');
          transcript.append(b);
        }
        if (t.narration && !failed) { transcript.append(messageBubble('narration', t.narration, t.id, 'narration', { redoable: t.redoable || t.id === turns.at(-1)?.id, branchable: t.branchable })); }
      }
      const tail = turns.at(-1);
      lastTurn = tail ? { id: tail.id, status: tail.status, playerInput: tail.playerInput } : null;
      if (tail?.status === 'review') transcript.append(reviewBar(tail.id));
      else if (tail && tail.status !== 'complete') failedNotice(tail.id, tail.status === 'rejected' ? 'This attempt was stopped.' : `This attempt failed${tail.meta?.error ? ` — ${tail.meta.error}` : '.'}`);
      // (Named apart from the outer `lastTurn`: a block-scoped one here made the assignment above throw, unseen.)
      const lastDone = turns.filter((t) => t.status === 'complete').at(-1);
      if (lastDone?.meta?.mode === 'dialogue' && !lastDone.meta.reply?.act) {
        let name = 'them';
        try { name = (await api.get(`/api/stories/${storyId}/minds`)).characters.find((c) => c.objectId === lastDone.meta.partner)?.name || name; } catch {}
        setDialogue({ partner: lastDone.meta.partner, name });
      }
      follow = true;
      scrollDown(true); // a (re)loaded transcript always opens at the latest exchange
    } catch {}
    refreshUndo();
  }
  await redrawTranscript();

  // A brand-new story opens itself: the storyteller sets the scene unprompted.
  let autoOpened = false;
  async function maybeAutoOpen() {
    if (autoOpened || turnCount > 0 || busy || !wsOpen()) return;
    autoOpened = true;
    // A new Minds story asks who you play first (docs/11 §2.1); skipping lets the narrator decide.
    if (story.settings?.engine === 'minds') {
      let hasPc = true;
      try { hasPc = (await api.get(`/api/stories/${storyId}/minds`)).characters.some((c) => c.isPlayer); } catch {}
      if (!hasPc && (await showPlayerForm(null)) === 'cancelled') return; // backed out: the story waits for you
      if (turnCount > 0 || busy || !wsOpen()) return;
    }
    showStage('the storyteller opens the story…');
    submitText('', false);
  }

  // Feature 1: delete the latest exchange (halting any in-flight response) and
  // put the prompt back in the box for editing. State (summaries, memory, …)
  // is restored server-side to before the message was sent.
  let rewinding = false;
  rewindBtn.addEventListener('click', async () => {
    if (rewinding) return;
    const failedLast = lastTurn && lastTurn.status !== 'complete';
    if (!confirm(failedLast
      ? 'Discard the failed attempt? Your message goes back in the box.'
      : 'Delete the last exchange? This removes the latest response (and your message before it, which goes back in the box) and restores everything to before it.')) return;
    rewinding = true; rewindBtn.disabled = true;
    try {
      const r = await api.post(`/api/stories/${storyId}/rewind`, lastTurn ? { turnId: lastTurn.id } : {});
      current = null; setBusy(false);
      await redrawTranscript();
      if (r.playerInput) { input.value = r.playerInput; input.dispatchEvent(new Event('input')); }
      addStatus('(rewound — edit your message and send again)');
      input.focus();
      renderDrawer(); refreshSceneHeader();
    } catch (e) { addStatus('rewind failed: ' + e.message); }
    rewinding = false; rewindBtn.disabled = false;
  });

  // ---- Drawer tabs (Memory always; Summaries/Threads under debug) ----
  let activeTab = story?.settings?.engine === 'minds' ? 'cast' : 'memory';
  // Set by "open mind" (from a dossier) so the NPC minds tab expands & scrolls
  // to that character on its next render.
  let pendingMindExpand = null;

  // Jump from a major character's dossier straight to its mind (personality &
  // private notes) in the NPC minds drawer tab.
  async function openMind(oid) {
    if (!story.settings?.npcStories?.enabled) { alert('Character minds live in NPC story mode — enable it in ⚙ Story.'); return; }
    document.querySelectorAll('.modal-bg').forEach((m) => m.remove());
    openDossier = null;
    pendingMindExpand = oid;
    activeTab = 'minds';
    drawer.classList.add('open'); // matters on narrow screens where the drawer is off-canvas
    await renderDrawer();
  }
  async function renderDrawer() {
    const isMinds = story.settings?.engine === 'minds';
    const tabs = isMinds ? [['cast', 'Cast'], ...(advanced ? [['pov', 'POV']] : []), ['memory', 'Places & things']] : [['memory', 'Memory']];
    // NPC Story Mode: each character's mind (personality + private notes) is a
    // first-class, player-editable panel — the mode's replacement for the
    // memory browser's NPC role.
    if (story.settings?.npcStories?.enabled) tabs.unshift(['minds', 'NPC minds']);
    if (debug) tabs.push(['summaries', 'Summaries'], ['threads', 'Threads']);
    if (!tabs.find((t) => t[0] === activeTab)) activeTab = tabs[0][0];
    const tabRow = h('div', { class: 'tabs' }, ...tabs.map(([k, label]) =>
      h('button', { class: 'tab' + (activeTab === k ? ' active' : ''), onclick: () => { activeTab = k; renderDrawer(); } }, label)));
    const body = h('div', { class: 'drawer-body' }, h('div', { class: 'empty' }, 'Loading…'));
    drawer.replaceChildren(tabRow, body);
    if (activeTab === 'cast') await minds.renderCastTab(mindsCtx, body);
    else if (activeTab === 'pov') await minds.renderPovTab(mindsCtx, body);
    else if (activeTab === 'minds') await renderMinds(body);
    else if (activeTab === 'memory' && isMinds) await minds.renderPlacesTab(mindsCtx, body);
    else if (activeTab === 'memory') await renderMemory(body);
    else if (activeTab === 'summaries') await renderSummaries(body);
    else await renderThreads(body);
  }

  // ---- NPC minds (NPC Story Mode): view & repair each character's head. ----
  async function renderMinds(body) {
    body.replaceChildren();
    const expandOid = pendingMindExpand; pendingMindExpand = null;
    let profiles = [];
    try { profiles = await api.get(`/api/stories/${storyId}/npc-profiles`); } catch {}
    if (!profiles.length) {
      body.append(h('div', { class: 'empty' }, 'No character minds yet — they appear when a major character enters a scene.'));
      return;
    }
    for (const p of profiles) {
      const persona = h('textarea', { rows: '4', placeholder: '(personality is being seeded…)' }); persona.value = p.personality || '';
      const notes = h('textarea', { rows: '6', placeholder: '(no notes yet — they write these themselves as they play)' }); notes.value = p.notes || '';
      const status = h('span', { class: 'sub' });
      const save = h('button', { class: 'link' }, 'save');
      save.addEventListener('click', async () => {
        status.textContent = 'saving…';
        try { await api.put(`/api/npc-profiles/${p.objectId}`, { personality: persona.value, notes: notes.value }); status.className = 'sub ok'; status.textContent = '✓'; }
        catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
      });
      const details = h('div', { class: 'facts hidden' },
        h('div', { class: 'sub' }, 'Personality (stable — who they are)'), persona,
        h('div', { class: 'sub' }, 'Private notes (their own memory — they rewrite these each round they act)'), notes,
        h('div', { class: 'row', style: 'gap:8px' }, save, status));
      const card = h('div', { class: 'mem-obj' },
        h('div', { class: 'mem-head' },
          h('span', { class: 'mem-name', onclick: () => details.classList.toggle('hidden') }, p.name),
          h('span', { class: 'sub', onclick: () => details.classList.toggle('hidden') }, p.personality ? 'mind' : 'seeding…')),
        details);
      body.append(card);
      // Arrived here via a dossier's "mind" link → open this one and reveal it.
      if (expandOid && p.objectId === expandOid) {
        details.classList.remove('hidden');
        card.classList.add('mind-focus');
        requestAnimationFrame(() => card.scrollIntoView({ block: 'start', behavior: 'smooth' }));
        setTimeout(() => card.classList.remove('mind-focus'), 1600);
      }
    }
  }

  async function renderMemory(body) {
    body.replaceChildren();
    const scope = debug ? 'storyteller' : 'player';

    // Feature: the salience system is optional per story.
    let salienceOn = story.settings?.salience?.enabled !== false;
    const salBtn = h('button', { class: 'link' }, salienceOn ? 'on' : 'off');
    salBtn.addEventListener('click', async () => {
      salienceOn = !salienceOn;
      await api.patch(`/api/stories/${storyId}`, { settings: { salience: { enabled: salienceOn } } });
      story.settings = { ...(story.settings || {}), salience: { enabled: salienceOn } };
      salBtn.textContent = salienceOn ? 'on' : 'off';
    });
    // Manual cleanup: unify duplicate entities + consolidate facts, right now.
    const cleanBtn = h('button', { class: 'link', title: 'Run the memory cleanup now: unify entities recorded under different names, deduplicate & merge facts, refresh summaries. Runs automatically every 10 turns.' }, 'clean up');
    cleanBtn.addEventListener('click', async () => {
      cleanBtn.textContent = 'cleaning…'; cleanBtn.disabled = true;
      try { await api.post(`/api/stories/${storyId}/memory/maintenance`); } catch (e) { alert('cleanup failed: ' + e.message); }
      // The memory.updated WS event re-renders the tab when the job finishes.
    });
    // Manual re-scan: re-run the memory scribe over recent turns when a pass
    // missed something (duplicates are filtered automatically on apply).
    const rescanBtn = h('button', { class: 'link', title: 'Re-run the memory scribe over the last few exchanges — use when it missed something important. Already-recorded facts are not duplicated.' }, 're-scan turns');
    rescanBtn.addEventListener('click', async () => {
      rescanBtn.textContent = 're-scanning…'; rescanBtn.disabled = true;
      try { await api.post(`/api/stories/${storyId}/memory/rescan`, {}); } catch (e) { alert('re-scan failed: ' + e.message); }
      // The memory.updated WS event re-renders the tab when the jobs finish.
    });
    body.append(h('div', { class: 'row item-tools' },
      h('span', { class: 'sub', title: 'Importance weighting & decay of memory objects. Off = salience frozen and ignored in ranking.' }, 'Salience system:'), salBtn, cleanBtn, rescanBtn));

    // Suggestion inbox.
    let suggestions = [];
    try { suggestions = await api.get(`/api/stories/${storyId}/memory/suggestions`); } catch {}
    if (suggestions.length) {
      body.append(h('div', { class: 'inbox' }, h('div', { class: 'inbox-h' }, `Suggestions (${suggestions.length})`),
        ...suggestions.map((s) => h('div', { class: 'sug' }, h('span', {}, s.reason || `${s.type}`),
          h('span', { class: 'row' },
            h('button', { class: 'link', onclick: async () => { await api.post(`/api/memory/suggestions/${s.id}`, { action: 'accept' }); renderMemory(body); } }, 'merge'),
            h('button', { class: 'link', onclick: async () => { await api.post(`/api/memory/suggestions/${s.id}`, { action: 'reject' }); renderMemory(body); } }, 'dismiss'))))));
    }
    // Object list grouped by type.
    let objects = [];
    try { objects = await api.get(`/api/stories/${storyId}/memory/objects?scope=${scope}`); } catch {}
    if (!objects.length) { body.append(h('div', { class: 'empty' }, 'No memory yet — play a few turns and the scribe will populate this.')); }
    const byType = {};
    for (const row of objects) (byType[row.object.type] ||= []).push(row);
    for (const [type, rows] of Object.entries(byType)) {
      body.append(h('div', { class: 'mem-type' }, type));
      for (const row of rows) body.append(memObjectCard(row, scope, () => renderMemory(body), objects));
    }
    // Quick add.
    body.append(h('details', { class: 'quickadd' }, h('summary', {}, '+ Add object manually'), quickAddObject(() => renderMemory(body))));
  }

  function memObjectCard(row, scope, refresh, allObjects) {
    const { object, view } = row;
    const facts = (view?.facts) || [];
    const factList = h('div', { class: 'facts hidden' });
    const head = h('div', { class: 'mem-head' },
      h('span', { class: 'mem-name', onclick: () => factList.classList.toggle('hidden') }, object.name),
      h('span', { class: 'sub', onclick: () => factList.classList.toggle('hidden') }, `${facts.length} fact${facts.length === 1 ? '' : 's'}`));
    // Characters can be promoted to major NPCs (own agent) or demoted.
    if (object.type === 'character') {
      const isActive = activeNpcIds.has(object.id);
      const btn = h('button', { class: 'link', onclick: async (ev) => {
        ev.stopPropagation();
        const q = isActive
          ? `Demote ${object.name}? They stop acting with their own mind; the storyteller voices them again.`
          : `Promote ${object.name} to a major character? They get their own mind and a full dossier (persona, looks, belongings, skills, state, goals) written by the AI.`;
        if (!confirm(q)) return;
        await api.post(`/api/stories/${storyId}/npcs/${object.id}/${isActive ? 'demote' : 'promote'}`);
        await refreshSceneHeader(); refresh();
      } }, isActive ? 'demote' : 'promote');
      head.append(btn);
    }
    const card = h('div', { class: 'mem-card' }, head, factList);
    if (object.summary) factList.append(h('div', { class: 'mem-summary' }, object.summary));

    // Feature 5: edit / delete the object itself (+ full dossier view).
    const objTools = h('div', { class: 'row item-tools' },
      h('button', { class: 'link', onclick: () => showDossier(object.id) }, 'dossier'),
      h('button', { class: 'link', onclick: () => objForm.classList.toggle('gone') }, 'edit'),
      h('button', { class: 'link danger', onclick: async () => {
        if (!confirm(`Delete "${object.name}" and all its facts?`)) return;
        await api.del(`/api/memory/objects/${object.id}`); refresh(); refreshSceneHeader();
      } }, 'delete'));
    const nameIn = h('input', { value: object.name });
    const sumIn = h('input', { value: object.summary || '', placeholder: 'Summary' });
    const objForm = h('div', { class: 'form gone' }, nameIn, sumIn,
      h('button', { class: 'small primary', onclick: async () => {
        await api.patch(`/api/memory/objects/${object.id}`, { name: nameIn.value, summary: sumIn.value }); refresh();
      } }, 'Save'));
    factList.append(objTools, objForm);

    // Merge duplicate entities: fold another object (same character under a
    // different name) into this one — facts, knowledge and aliases follow.
    const others = (allObjects || []).map((r) => r.object).filter((o) => o.id !== object.id);
    if (others.length) {
      const mergeSel = h('select', {},
        h('option', { value: '' }, 'merge another object into this…'),
        ...others.map((o) => h('option', { value: o.id }, `${o.name} (${o.type})`)));
      mergeSel.addEventListener('change', async () => {
        const mergeId = mergeSel.value;
        if (!mergeId) return;
        const victim = others.find((o) => o.id === mergeId);
        if (!confirm(`Merge "${victim?.name}" into "${object.name}"? Its facts and aliases move here; the duplicate is deleted.`)) { mergeSel.value = ''; return; }
        try { await api.post(`/api/memory/objects/${object.id}/merge`, { mergeId }); } catch (e) { alert('merge failed: ' + e.message); }
        refresh(); refreshSceneHeader();
      });
      objForm.append(mergeSel);
    }

    for (const f of facts) factList.append(factRow(f, refresh));
    factList.append(h('details', { class: 'quickadd' }, h('summary', {}, '+ fact'), quickAddFact(object.id, refresh)));
    return card;
  }

  // In-game clock stamp on a fact ("d2 14:30"), when the engine recorded one.
  function gameTimeTag(min) {
    if (min == null) return null;
    const day = Math.floor(min / 1440) + 1, hh = Math.floor((min % 1440) / 60), mm = min % 60;
    return h('span', { class: 'sub', title: 'In-game time when this was recorded' }, `d${day} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  }

  // Feature 5: a fact row with inline edit (content/category/level/tier) and delete.
  function factRow(f, refresh) {
    const row = h('div', { class: 'fact' },
      h('span', { class: `lvl ${f.detailLevel}` }, f.detailLevel),
      h('span', { class: `tier ${f.tier || 'mid'}` }, f.tier || 'mid'),
      h('span', { class: 'fcat' }, f.category),
      ...(gameTimeTag(f.gameTimeMin) ? [gameTimeTag(f.gameTimeMin)] : []),
      h('span', {}, f.content),
      h('button', { class: 'link', onclick: () => startEdit() }, '✎'),
      h('button', { class: 'link danger', onclick: async () => {
        if (!confirm('Delete this fact?')) return;
        await api.del(`/api/memory/facts/${f.id}?hard=true`); refresh();
      } }, '✕'));
    function startEdit() {
      const content = h('input', { value: f.content });
      const cat = h('input', { value: f.category });
      const lvl = h('select', {}, ...['visible', 'known', 'secret', 'hidden'].map((l) => h('option', { ...(l === f.detailLevel ? { selected: true } : {}) }, l)));
      const tier = h('select', {}, ...['major', 'mid', 'minor'].map((t) => h('option', { ...(t === (f.tier || 'mid') ? { selected: true } : {}) }, t)));
      const form = h('div', { class: 'form' }, content, cat, lvl, tier,
        h('button', { class: 'small primary', onclick: async () => {
          await api.patch(`/api/memory/facts/${f.id}`, { content: content.value, category: cat.value, detailLevel: lvl.value, tier: tier.value }); refresh();
        } }, 'Save'),
        h('button', { class: 'small', onclick: () => { form.replaceWith(row); } }, 'Cancel'));
      row.replaceWith(form);
    }
    return row;
  }

  function quickAddObject(refresh) {
    const name = h('input', { placeholder: 'Name' });
    const type = h('select', {}, ...['character', 'item', 'location', 'faction', 'event', 'lore'].map((t) => h('option', {}, t)));
    const summary = h('input', { placeholder: 'Summary (optional)' });
    const btn = h('button', { class: 'small primary' }, 'Create');
    btn.addEventListener('click', async () => { if (!name.value) return; await api.post(`/api/stories/${storyId}/memory/objects`, { name: name.value, type: type.value, summary: summary.value }); refresh(); });
    return h('div', { class: 'form' }, name, type, summary, btn);
  }

  function quickAddFact(objectId, refresh) {
    const content = h('input', { placeholder: 'Fact content' });
    const cat = h('input', { placeholder: 'category', value: 'state' });
    const lvl = h('select', {}, ...['visible', 'known', 'secret', 'hidden'].map((l) => h('option', {}, l)));
    const tier = h('select', {}, ...['major', 'mid', 'minor'].map((t) => h('option', { ...(t === 'mid' ? { selected: true } : {}) }, t)));
    const btn = h('button', { class: 'small primary' }, 'Add');
    btn.addEventListener('click', async () => { if (!content.value) return; await api.post(`/api/memory/objects/${objectId}/facts`, { content: content.value, category: cat.value, detailLevel: lvl.value, tier: tier.value }); refresh(); });
    return h('div', { class: 'form' }, content, cat, lvl, tier, btn);
  }

  async function renderSummaries(body) {
    body.replaceChildren();
    // The hidden in-game clock (debug view only — the story never states it).
    try {
      const s = await api.get(`/api/stories/${storyId}`);
      if (s && s.clockMin != null) {
        const day = Math.floor(s.clockMin / 1440) + 1, hh = Math.floor((s.clockMin % 1440) / 60), mm = s.clockMin % 60;
        body.append(h('div', { class: 'row item-tools' }, h('span', { class: 'sub' },
          `In-game clock: Day ${day}, ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`)));
      }
    } catch {}
    let sums = [];
    try { sums = await api.get(`/api/stories/${storyId}/summaries`); } catch {}
    if (!sums.length) { body.append(h('div', { class: 'empty' }, 'No summaries yet.')); return; }
    for (const s of sums) body.append(h('div', { class: 'mem-card' },
      h('div', { class: 'mem-head' }, h('span', { class: 'mem-name' }, s.scope === 'story' ? 'Story digest' : 'Scene summary'), h('span', { class: 'sub' }, `→ turn ${s.coversToTurnIndex}`)),
      h('div', { class: 'mem-summary' }, s.content || '(empty)')));
  }

  // Feature 7: parsed, human-readable view of agent threads (prompts &
  // replies), with the raw JSON tucked behind a toggle.
  function kvNode(val) {
    if (val === null || val === undefined) return h('span', { class: 'kv-val sub' }, '—');
    if (typeof val !== 'object') return h('span', { class: 'kv-val' }, String(val));
    if (Array.isArray(val)) {
      if (!val.length) return h('span', { class: 'kv-val sub' }, '(none)');
      return h('div', { class: 'kv-list' }, ...val.map((v) => h('div', { class: 'kv-item' }, kvNode(v))));
    }
    // Fact-like objects → one readable row: category 25% | subcategory 25% |
    // content 50%, with the remaining fields in a muted meta line below.
    if ('content' in val && 'category' in val) {
      const rest = Object.entries(val).filter(([k, v]) => !['category', 'subcategory', 'content'].includes(k) && v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length));
      return h('div', { class: 'kv-fact' },
        h('div', { class: 'fact-grid' },
          h('span', { class: 'fcat' }, String(val.category ?? '')),
          h('span', { class: 'fcat sub' }, String(val.subcategory ?? '')),
          h('span', { class: 'fg-content' }, String(val.content ?? ''))),
        rest.length ? h('div', { class: 'sub fg-meta' }, rest.map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')) : null);
    }
    return h('div', { class: 'kv-obj' }, ...Object.entries(val).map(([k, v]) => h('div', { class: 'kv-row' }, h('span', { class: 'kv-key' }, k), kvNode(v))));
  }

  function parsedPayload(l) {
    const p = l.payload || {};
    const box = h('div', { class: 'thread-parsed' });
    if (p.error) box.append(h('div', { class: 'call-error' }, `failed: ${p.error}`));
    if (l.direction === 'request') {
      if (p.model) box.append(h('div', { class: 'sub' }, `model: ${p.model}`));
      if (p.system) box.append(h('details', {}, h('summary', { class: 'sub' }, 'system prompt'), h('div', { class: 'prose' }, p.system)));
      for (const m of p.messages || []) {
        box.append(h('div', { class: 'msg' }, h('span', { class: `role-chip ${m.role}` }, m.role), h('div', { class: 'prose' }, m.content)));
      }
    } else {
      // Response: prefer the structured result; otherwise readable text with
      // any code/JSON fences pulled out into their own blocks.
      if (p.parsed && typeof p.parsed === 'object') box.append(kvNode(p.parsed));
      else {
        const text = String(p.text ?? '');
        let plain = text;
        const fences = [];
        plain = plain.replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, lang, code) => { fences.push({ lang, code }); return ''; });
        plain = plain.trim();
        if (!plain && !fences.length) {
          try { box.append(kvNode(JSON.parse(text))); } catch { box.append(h('div', { class: 'prose' }, text)); }
        } else {
          if (plain) {
            try { box.append(kvNode(JSON.parse(plain))); } catch { box.append(h('div', { class: 'prose' }, plain)); }
          }
          for (const f of fences) box.append(h('details', {}, h('summary', { class: 'sub' }, f.lang || 'code'), h('pre', { class: 'thread-payload' }, f.code.trim())));
        }
      }
      if (p.stopReason) box.append(h('div', { class: 'sub' }, `stop: ${p.stopReason}`));
    }
    box.append(h('details', {}, h('summary', { class: 'sub' }, 'raw JSON'), h('pre', { class: 'thread-payload' }, JSON.stringify(p, null, 2))));
    return box;
  }

  // One row per agent call: whose mind, when (turn · game time · clock), size,
  // speed, cache use — request and response together; failures say why.
  async function renderThreads(body) {
    body.replaceChildren();
    let calls = [];
    try { calls = await api.get(`/api/stories/${storyId}/calls?limit=40`); } catch {}
    if (!calls.length) { body.append(h('div', { class: 'empty' }, 'No agent activity yet.')); return; }
    const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    for (const c of calls) {
      const detail = h('div', { class: 'gone' });
      let built = false;
      const when = [c.turnIndex != null ? `turn ${c.turnIndex + 1}` : '', c.gameTime || '', clock(c.startedAt)].filter(Boolean).join(' · ');
      const cachePct = c.cacheRead && c.tokensIn ? ` · cache ${Math.round((100 * c.cacheRead) / c.tokensIn)}%` : '';
      const size = c.status === 'waiting'
        ? `${c.tokensIn ?? 0}tk sent · waiting ${Math.max(0, Math.round((Date.now() - c.startedAt) / 1000))}s`
        : c.status === 'failed'
          ? `failed after ${((c.durationMs ?? 0) / 1000).toFixed(1)}s`
          : `${c.tokensIn ?? 0}→${c.tokensOut ?? 0}tk · ${((c.durationMs ?? 0) / 1000).toFixed(1)}s${cachePct}`;
      body.append(h('div', { class: `mem-card call ${c.status}` },
        h('div', { class: 'mem-head', onclick: () => {
          if (!built) {
            detail.append(h('div', { class: 'sub' }, 'request'), parsedPayload(c.request));
            if (c.response) detail.append(h('div', { class: 'sub' }, 'response'), parsedPayload(c.response));
            built = true;
          }
          detail.classList.toggle('gone');
        } },
          h('div', { class: 'call-who' }, h('span', { class: `role-badge ${c.role}` }, c.role), h('b', {}, c.mind)),
          h('div', { class: 'call-meta' }, h('span', { class: 'sub' }, when), h('span', { class: c.status === 'failed' ? 'sub err' : 'sub' }, size))),
        c.error ? h('div', { class: 'call-error' }, c.error) : null,
        detail));
    }
  }

  // ---- WebSocket (with auto-reconnect and a tappable status dot) ----
  let ws = null, current = null, busy = false, lastInput = '';
  let disposed = false, reconnectTimer = null;
  const wsInfo = { attempts: 0, since: null, lastClose: null, nextRetryAt: null };
  const setBusy = (b) => { busy = b; sendBtn.disabled = b; cancelBtn.disabled = !b; if (b) undoBar.style.display = 'none'; };
  const wsOpen = () => ws && ws.readyState === WebSocket.OPEN;

  function connectWs() {
    if (disposed) return;
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { wsDot.classList.add('on'); wsInfo.attempts = 0; wsInfo.since = Date.now(); wsInfo.lastClose = null; wsInfo.nextRetryAt = null; maybeAutoOpen(); };
    ws.onclose = (ev) => {
      wsDot.classList.remove('on');
      wsInfo.lastClose = { code: ev.code, reason: ev.reason || '', at: Date.now() };
      scheduleReconnect();
    };
    ws.onerror = () => wsDot.classList.remove('on');
    ws.onmessage = onWsMessage;
  }
  function scheduleReconnect() {
    if (disposed || reconnectTimer) return;
    wsInfo.attempts++;
    const delay = Math.min(15000, 1000 * 2 ** Math.min(4, wsInfo.attempts - 1));
    wsInfo.nextRetryAt = Date.now() + delay;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWs(); }, delay);
  }
  // Leaving the page stops the reconnect loop and closes the socket.
  const dispose = () => { disposed = true; clearTimeout(reconnectTimer); try { ws?.close(); } catch {} window.removeEventListener('hashchange', dispose); };
  window.addEventListener('hashchange', dispose);

  // Tapping the green/red dot explains the connection state.
  wsDot.style.cursor = 'pointer';
  wsDot.title = 'connection status — tap for details';
  wsDot.addEventListener('click', async () => {
    const rows = [];
    const row = (k, v) => h('div', { class: 'kv-row' }, h('span', { class: 'kv-key' }, k), h('span', { class: 'kv-val' }, v));
    if (wsOpen()) rows.push(row('connection', `✓ connected${wsInfo.since ? ` (since ${new Date(wsInfo.since).toLocaleTimeString()})` : ''}`));
    else {
      rows.push(row('connection', '✗ disconnected'));
      if (wsInfo.lastClose) rows.push(row('closed', `code ${wsInfo.lastClose.code}${wsInfo.lastClose.reason ? ` — ${wsInfo.lastClose.reason}` : ''} at ${new Date(wsInfo.lastClose.at).toLocaleTimeString()}`));
      if (wsInfo.nextRetryAt) rows.push(row('retrying', `attempt ${wsInfo.attempts}, next in ~${Math.max(0, Math.round((wsInfo.nextRetryAt - Date.now()) / 1000))}s`));
    }
    const healthRow = row('server', 'checking…');
    rows.push(healthRow);
    const v = versionInfo();
    if (v) rows.push(row('version', `${v.commit || 'unknown'}${v.startedAt ? ` · server started ${new Date(v.startedAt).toLocaleString()}` : ''}${v.restartNeeded ? ' · restart needed' : ''}`));
    const reconnectBtn = h('button', { class: 'small' }, 'Reconnect now');
    const modal = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target.classList.contains('modal-bg')) modal.remove(); } },
      h('div', { class: 'modal' },
        h('h3', {}, 'Connection'),
        h('div', { class: 'kv-obj' }, ...rows),
        h('div', { class: 'row', style: 'margin-top:8px; gap:10px' },
          reconnectBtn,
          h('button', { class: 'ghost', onclick: () => modal.remove() }, 'Close'))));
    reconnectBtn.addEventListener('click', () => { clearTimeout(reconnectTimer); reconnectTimer = null; try { ws?.close(); } catch {} connectWs(); modal.remove(); });
    document.body.append(modal);
    // Distinguish "server down" from "websocket blocked": probe the HTTP API.
    try {
      const r = await fetch('/api/system/health', { signal: AbortSignal.timeout(4000) });
      const j = r.ok ? await r.json() : null;
      healthRow.lastChild.textContent = r.ok ? `✓ reachable (providers: ${(j?.providers || []).join(', ') || 'none'})` : `✗ HTTP ${r.status}`;
    } catch (e) { healthRow.lastChild.textContent = '✗ unreachable — is the PRPG server running? (' + e.message + ')'; }
    checkVersion();
  });

  function onWsMessage(ev) {
    const m = JSON.parse(ev.data);
    switch (m.t) {
      case 'turn.accepted':
        currentTurnId = m.turnId;
        // A new message went out: background failures from before it are old news.
        transcript.querySelectorAll('.job-notice').forEach((el) => el.remove());
        // The server dropped any failed attempt before this turn; drop it here too.
        if (lastTurn && lastTurn.status !== 'complete' && lastTurn.id !== m.turnId) transcript.querySelectorAll(`[data-turn="${lastTurn.id}"]`).forEach((el) => el.remove());
        if (pendingPlayerBubble) pendingPlayerBubble.dataset.turn = m.turnId;
        lastTurn = { id: m.turnId, status: 'streaming', playerInput: pendingPlayerText || '' };
        current = addBubble('narration cursor', ''); current.dataset.turn = m.turnId; showReplyStart(current); break;
      case 'turn.status': showStage(m.text); break;
      case 'turn.delta': if (!current) { clearStage(); current = addBubble('narration cursor', ''); if (currentTurnId) current.dataset.turn = currentTurnId; showReplyStart(current); } current.textContent += m.text; scrollDown(); break;
      case 'turn.final':
        clearStage();
        // Swap the live bubbles for edit/delete-capable ones now that the turn
        // has a persisted id — no reload needed to fix a just-written message.
        if (current) { const nb = messageBubble('narration', m.narration, m.turnId, 'narration', { redoable: true }); current.replaceWith(nb); current = nb; }
        if (pendingPlayerBubble) { const pb = messageBubble('player', pendingPlayerText, m.turnId, 'playerInput'); pendingPlayerBubble.replaceWith(pb); pendingPlayerBubble = null; }
        // Dice stay hidden from play — shown only in debug mode (and always in turn meta/logs).
        if (debug && m.meta?.rolls?.length) for (const r of m.meta.rolls) transcript.append(h('div', { class: 'tokens' }, `🎲 ${r.actor} — ${r.action}: ${r.chance}% vs d100=${r.roll} → ${r.outcome}${r.assessment ? `  (${r.assessment})` : ''}`));
        if (m.meta && (m.meta.promptTokensEst || m.meta.outputTokensEst)) transcript.append(h('div', { class: 'tokens' }, `~${m.meta.promptTokensEst || 0} in / ${m.meta.outputTokensEst || 0} out · ${m.meta.durationMs || 0}ms`));
        if (m.status === 'review') transcript.append(reviewBar(m.turnId));
        current = null; setBusy(false); scrollDown(); refreshUndo();
        lastTurn = { id: m.turnId, status: m.status === 'review' ? 'review' : 'complete', playerInput: lastTurn?.id === m.turnId ? lastTurn.playerInput : pendingPlayerText || '' };
        if (m.meta?.mode === 'dialogue' && m.meta.reply?.act) {
          addStatus(`— ${dialogue?.name || 'They'} act${dialogue ? 's' : ''}: ${m.meta.reply.act}. The conversation ends. —`);
          setDialogue(null);
          setTimeout(() => submitText('', false), 300);
        } else if (m.meta?.mode && m.meta.mode !== 'dialogue') setDialogue(null);
        break;
      case 'turn.rejected':
      case 'turn.error': {
        clearStage();
        if (current) current.remove();
        const tid = m.turnId || currentTurnId;
        // The attempt didn't happen: its message is marked as not delivered, with Retry / Discard.
        if (pendingPlayerBubble) { pendingPlayerBubble.classList.add('failed'); if (tid) pendingPlayerBubble.dataset.turn = tid; }
        if (tid) {
          lastTurn = { id: tid, status: m.t === 'turn.rejected' ? 'rejected' : 'error', playerInput: pendingPlayerText || lastInput || '' };
          failedNotice(tid, m.t === 'turn.rejected' ? 'Stopped.' : `The turn failed — ${m.message}`);
        } else {
          // Nothing ran (e.g. the story changed under a Retry): show the server's truth again.
          redrawTranscript().then(() => addStatus(`(${m.message})`));
        }
        // Don't lose the message: put it back in the box for another try.
        if (m.t === 'turn.error' && !input.value.trim() && lastInput) { input.value = lastInput; input.dispatchEvent(new Event('input')); }
        current = null; pendingPlayerBubble = null; setBusy(false);
        break;
      }
      case 'summary.updated': if (activeTab === 'summaries') renderDrawer(); break;
      case 'memory.updated': if (activeTab === 'memory') renderDrawer(); refreshDossierIfOpen(m.objectIds); break;
      case 'npc.profile.updated': if (m.storyId === storyId) { if (activeTab === 'minds') renderDrawer(); refreshDossierIfOpen(m.objectIds); } break;
      case 'scene.changed': api.get(`/api/stories/${storyId}`).then((s) => { sceneLabel.textContent = s.scene?.title || 'Scene'; }).catch(() => {}); refreshSceneHeader(); break;
      case 'minds.updated': if (m.storyId === storyId) {
        refreshSceneHeader(); if (activeTab === 'cast') renderDrawer();
        // A mind that got written after all: its failure notice goes.
        for (const oid of m.objectIds || []) transcript.querySelectorAll(`.job-notice[data-object="${oid}"]`).forEach((el) => el.remove());
      } break;
      case 'story.rewound': if (m.storyId === storyId && !rewinding) { current = null; setBusy(false); redrawTranscript(); renderDrawer(); refreshSceneHeader(); } break;
      case 'story.undone': if (m.storyId === storyId && !undoBtn.disabled) { redrawTranscript(); renderDrawer(); refreshSceneHeader(); } break;
      case 'thread.activity': if (m.storyId === storyId) noteAgentActivity(m.entry); if (activeTab === 'threads') renderDrawer(); break;
      // A background agent (scribe, archiver, dossier…) gave up after retries —
      // surface the full error in the transcript instead of failing silently.
      case 'job.failed': if (m.storyId === storyId) { markAgentError(m.type); jobFailedNotice(m); } break;
      // An overloaded provider: say so in the live line instead of looking stuck.
      case 'provider.waiting': if (busy) showStage(`the provider is busy — trying again in ${Math.max(1, Math.round(m.waitMs / 1000))} s…`); break;
    }
  }

  async function handleSlash(text) {
    if (text.startsWith('/look')) {
      const name = text.slice(5).trim();
      if (!name) { addStatus('usage: /look <name>'); return true; }
      try { const view = await api.get(`/api/stories/${storyId}/look?name=${encodeURIComponent(name)}`); showLook(view); }
      catch (e) { addStatus(e.message); }
      return true;
    }
    if (text === '/scene') { newSceneBtn.click(); return true; }
    if (text === '/retry') { if (lastInput !== undefined) submitText(lastInput, true); return true; }
    return false;
  }

  function showLook(view) {
    const facts = (view?.facts) || [];
    const modal = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target.classList.contains('modal-bg')) modal.remove(); } },
      h('div', { class: 'modal' },
        h('h3', {}, view?.name || 'You see nothing.'),
        view?.summary ? h('div', { class: 'mem-summary' }, view.summary) : null,
        ...(facts.length ? facts.map((f) => h('div', { class: 'fact' }, h('span', { class: 'fcat' }, f.category), h('span', {}, f.content))) : [h('div', { class: 'empty' }, 'Nothing more is apparent.')]),
        h('button', { class: 'ghost', onclick: () => modal.remove() }, 'Close')));
    document.body.append(modal);
  }

  /** Try to send; returns false (with a visible reason) instead of silently dropping. */
  function submitText(text, isRetry) {
    if (busy) { addStatus('(the storyteller is still working — wait or press Stop)'); return false; }
    if (!wsOpen()) { addStatus('(not connected — your message is kept; tap the status dot for details)'); return false; }
    if (lastTurn?.status === 'review') { addStatus('(accept the last reply first — or ↻ write it again)'); return false; }
    currentTurnId = null;
    if (!isRetry && text) { pendingPlayerBubble = addBubble('player', text); scrollDown(true); }
    else pendingPlayerBubble = null;
    pendingPlayerText = text;
    lastInput = text;
    setBusy(true);
    resetAgentStatus(); // fresh round — clear last turn's agent activity
    const force = !dialogue && forced.size ? [...forced] : undefined;
    const floorIds = !dialogue && floor.size ? [...floor] : undefined;
    ws.send(JSON.stringify({ t: 'turn.submit', storyId, input: text, ...(dialogue ? { dialogue: { partner: dialogue.partner } } : {}), ...(force ? { force } : {}), ...(floorIds ? { floor: floorIds } : {}), ...(wantReview() ? { review: true } : {}) }));
    if (force || floorIds) { forced.clear(); floor.clear(); refreshSceneHeader(); }
    return true;
  }

  const submit = async () => {
    const text = input.value.trim();
    if (text.startsWith('/')) {
      if (await handleSlash(text)) { clearInput(); return; }
    }
    // Clear the box only once the message is actually on its way.
    if (submitText(text, false)) { clearInput(); updateInputPreview(); }
  };
  sendBtn.addEventListener('click', submit);
  cancelBtn.addEventListener('click', () => { if (wsOpen()) ws.send(JSON.stringify({ t: 'turn.cancel', storyId })); });
  // Enter inserts a line break (multi-line prompts are the norm here — an
  // accidental Enter must never fire a half-written message). Sending is the
  // Send button or Ctrl/Cmd+Enter.
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; updateInputPreview(); saveDraft(); });
  // A restored draft: size the box to it once it is on the page.
  if (input.value) requestAnimationFrame(() => input.dispatchEvent(new Event('input')));

  connectWs();
  renderDrawer();
  refreshSceneHeader();
}

// ---------------- Settings ----------------
// Provider connections → models → tiers → role mapping (docs/12). The user
// normally only touches the Tiers card: every role on a tier follows it.
const ROLE_LABELS = { storyteller: 'Storyteller', npc: 'NPC', scribe_memory: 'Memory scribe', scribe_story: 'Story scribe', overseer: 'Rule overseer', context_planner: 'Context planner', adjudicator: 'Adjudicator', player_intake: 'Character interviewer', randomizer: 'Premise randomizer', narrator: 'Narrator', character: 'Character mind', distributor: 'Block fallback', seeder: 'Seeder', compactor: 'Compactor', director: 'Director' };
const newSettingsId = (p) => p + Math.random().toString(36).slice(2, 8);
const capsForPreset = (preset) => (preset === 'deepseek' || preset === 'openrouter' ? { sampling: true, reasoning: 'toggle', json: 'json_object' } : { sampling: true, reasoning: 'none', json: 'json_object' });
const opt = (value, label, current) => h('option', { value, ...(value === current ? { selected: true } : {}) }, label);
const mini = (label, el) => h('div', { class: 'mini' }, h('span', { class: 'sub' }, label), el);
// A settings box's header: its name and its own buttons on one line, a short note under them.
const blockHead = (title, note, ...buttons) =>
  h('div', { class: 'block-head' }, h('div', { class: 'block-title' }, title, h('span', { style: 'flex:1' }), ...buttons), note ? h('div', { class: 'sub' }, note) : null);

async function renderSettings() {
  app.replaceChildren(topbar(h('button', { class: 'ghost small', onclick: () => (location.hash = '/') }, '← Home')), h('div', { class: 'scroll' }, h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Loading…'))));
  let view, prompts, seedMeta;
  try { view = await api.get('/api/settings/config'); prompts = await api.get('/api/settings/prompts'); seedMeta = await api.get('/api/settings/seeds'); }
  catch (e) { app.replaceChildren(topbar(), h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Failed to load settings: ' + e.message))); return; }
  const seedNote = `${seedMeta.count} phrases · ${seedMeta.overridden ? 'customised' : 'default'} ›`;
  const presets = view.presets;

  // Editable copy of the settings. A connection's apiKey here is only what the
  // user typed in this visit ('' = keep the saved key).
  let st, usage;
  const load = (v) => {
    st = {
      connections: v.connections.map((c) => ({ ...c, apiKey: '' })),
      models: v.models.map((m) => ({ ...m, caps: { ...m.caps } })),
      tiers: v.tiers.map((t) => ({ ...t })),
      roleTiers: { ...v.roleTiers },
    };
    usage = v.usage?.requests || {};
  };
  load(view);
  const perf = { jobConcurrency: 2, requestTimeoutMs: 180000, ...(view.performance || {}) };
  const modelLists = {}; // connection id → models fetched with "List models"
  let rolesOpen = false;

  const conn = (id) => st.connections.find((c) => c.id === id);
  const modelName = (m) => `${m.label || m.model || '(unnamed)'} · ${conn(m.providerId)?.label || '?'}`;
  const rolesOnTier = (tid) => view.roles.filter((r) => st.roleTiers[r.role] === tid).map((r) => r.label);
  const connTarget = (c) => ({ connectionId: c.id, preset: c.preset, kind: c.kind, baseUrl: c.baseUrl || undefined, apiKey: c.apiKey || undefined });
  const status = h('span', { class: 'sub' });
  const host = h('div');

  function tiersCard() {
    const rows = st.tiers.map((t) => {
      const used = rolesOnTier(t.id);
      const m = st.models.find((x) => x.id === t.modelId);
      const c = m && conn(m.providerId);
      const title = h('b', {}, t.label || 'Unnamed tier');
      const label = h('input', { value: t.label, placeholder: 'tier name', oninput: (e) => { t.label = e.target.value; title.textContent = t.label || 'Unnamed tier'; } });
      const model = h('select', { onchange: (e) => { t.modelId = e.target.value; paint(); } }, opt('', '— pick a model —', t.modelId), ...st.models.map((x) => opt(x.id, modelName(x), t.modelId)));
      const maxT = h('input', { type: 'number', min: '1', step: '1', value: t.maxTokens, oninput: (e) => (t.maxTokens = parseInt(e.target.value, 10) || 1) });
      const temp = h('input', { type: 'number', min: '0', max: '2', step: '0.1', placeholder: '—', value: t.temperature ?? '', title: 'Empty = not sent (some models reject it)', oninput: (e) => { const v = e.target.value.trim(); t.temperature = v === '' ? undefined : parseFloat(v); } });
      const reasoning = h('select', { onchange: (e) => (t.reasoning = e.target.value) }, opt('default', 'default', t.reasoning), opt('off', 'off', t.reasoning), opt('on', 'on', t.reasoning));
      const effort = h('select', { onchange: (e) => (t.effort = e.target.value || undefined) }, opt('', '—', t.effort || ''), ...['low', 'medium', 'high', 'max'].map((x) => opt(x, x, t.effort)));
      // If the tier's model is overloaded: another model on the same provider (OpenRouter routes it itself).
      const sameConn = st.models.filter((x) => m && x.providerId === m.providerId && x.id !== m.id);
      const fb = h('select', { title: 'When this model is overloaded, use this one instead (same provider)', onchange: (e) => { t.fallbackModelId = e.target.value; } },
        opt('', 'none', t.fallbackModelId || ''), ...sameConn.map((x) => opt(x.id, modelName(x), t.fallbackModelId)));
      const rm = h('button', { class: 'link', disabled: used.length > 0 || st.tiers.length <= 1, title: used.length ? 'Reassign its roles first (Role mapping)' : '', onclick: () => { st.tiers = st.tiers.filter((x) => x !== t); paint(); } }, 'remove');
      const reqs = c ? usage[c.id] || 0 : 0;
      const info = h('div', { class: 'sub tier-info' },
        used.length ? `Used by: ${used.join(', ')}` : 'Not used by any role yet',
        c ? ` · ${c.label}: ${reqs} request${reqs === 1 ? '' : 's'} today` : '',
        m && m.caps.reasoning === 'none' && t.reasoning !== 'default' ? ' · this model has no reasoning switch' : '',
        m && m.caps.reasoning === 'always' && t.reasoning === 'off' ? ' · this model always reasons, so "off" is ignored' : '',
        m && t.effort && m.caps.efforts && !m.caps.efforts.includes(t.effort) ? ` · effort "${t.effort}" isn't offered by this model (only ${m.caps.efforts.join(', ')}), so its default is used` : '');
      return h('div', { class: 'set-block' },
        blockHead(title, m ? modelName(m) : 'no model', rm),
        h('div', { class: 'tier-row' }, mini('name', label), mini('model', model), mini('max tokens', maxT), mini('temperature', temp), mini('reasoning', reasoning), mini('effort', effort), mini('if busy, use', fb)),
        info);
    });
    const add = h('button', { class: 'small', onclick: () => { st.tiers.push({ id: newSettingsId('t'), label: 'New tier', modelId: st.models[0]?.id || '', maxTokens: 2048, reasoning: 'default' }); paint(); } }, '+ Add tier');
    const suggest = h('button', { class: 'small', title: 'DeepSeek for every tier: v4-pro for Heavy, flash with reasoning off for Medium and Light', onclick: applySuggestedSetup }, 'Use suggested DeepSeek setup');
    return h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Model tiers ', helpLink('tiers')),
      h('div', { class: 'sub', style: 'margin-bottom:10px' }, 'Every AI role runs on a tier. Change a tier\'s model once and all its roles follow. Temperature left empty is not sent. Reasoning "off" makes characters and helpers much faster.'),
      ...rows, h('div', { class: 'row', style: 'gap:10px; flex-wrap:wrap' }, add, suggest));
  }

  function rolesCard() {
    const rows = view.roles.map((r) => h('div', { class: 'role-row' }, h('div', { class: 'role-name' }, r.label),
      h('select', { onchange: (e) => { st.roleTiers[r.role] = e.target.value; paint(); } }, ...st.tiers.map((t) => opt(t.id, t.label, st.roleTiers[r.role])))));
    return h('details', { class: 'card', ...(rolesOpen ? { open: true } : {}), ontoggle: (e) => (rolesOpen = e.target.open) },
      h('summary', {}, h('b', {}, 'Role mapping'), h('span', { class: 'sub' }, ' — which tier each AI role uses')), h('div', { style: 'margin-top:10px' }, ...rows));
  }

  function modelsCard() {
    const rows = st.models.map((m) => {
      const inUse = st.tiers.some((t) => t.modelId === m.id);
      const c = conn(m.providerId);
      const titleOf = () => m.label || m.model || 'New model';
      const title = h('b', {}, titleOf());
      const label = h('input', { value: m.label, placeholder: 'label', oninput: (e) => { m.label = e.target.value; title.textContent = titleOf(); } });
      const provider = h('select', { onchange: (e) => { m.providerId = e.target.value; paint(); } }, ...st.connections.map((x) => opt(x.id, x.label, m.providerId)));
      const model = h('input', { value: m.model, list: 'ml-' + m.providerId, placeholder: 'model id', oninput: (e) => { m.model = e.target.value; title.textContent = titleOf(); },
        onchange: () => { const known = (modelLists[m.providerId] || []).find((x) => x.id === m.model); if (known) { m.caps = { ...known.caps }; if (!m.label) m.label = known.name; paint(); } } });
      const testRes = h('span', { class: 'sub' });
      const test = h('button', { class: 'link', onclick: async () => {
        if (!c) return;
        testRes.className = 'sub'; testRes.textContent = '…';
        try { const r = await api.post('/api/settings/test', { ...connTarget(c), model: m.model }); testRes.className = r.ok ? 'sub ok' : 'sub err'; testRes.textContent = r.ok ? `✓ ${r.latencyMs}ms` : `✗ ${r.error}`; }
        catch (e) { testRes.className = 'sub err'; testRes.textContent = '✗ ' + e.message; }
      } }, 'test');
      const rm = h('button', { class: 'link', disabled: inUse, title: inUse ? 'A tier uses this model' : '', onclick: () => { st.models = st.models.filter((x) => x !== m); paint(); } }, 'remove');
      const json = h('select', { onchange: (e) => (m.caps.json = e.target.value) }, opt('json_object', 'JSON mode', m.caps.json), opt('schema', 'structured outputs', m.caps.json), opt('prompt', 'prompt only', m.caps.json));
      const reasoning = h('select', { onchange: (e) => (m.caps.reasoning = e.target.value) }, opt('toggle', 'switchable', m.caps.reasoning), opt('always', 'always on', m.caps.reasoning), opt('none', 'none', m.caps.reasoning));
      const sampling = h('input', { type: 'checkbox', ...(m.caps.sampling ? { checked: true } : {}), onchange: (e) => (m.caps.sampling = e.target.checked) });
      const tiersOn = st.tiers.filter((t) => t.modelId === m.id).map((t) => t.label || 'a tier');
      return h('div', { class: 'set-block' },
        blockHead(title, tiersOn.length ? `used by ${tiersOn.join(', ')}` : 'not used by a tier', test, rm),
        testRes,
        h('div', { class: 'model-row' }, mini('label', label), mini('provider', provider), mini('model id', model)),
        h('div', { class: 'caps-row sub' }, h('span', {}, 'JSON:'), json, h('span', {}, 'reasoning:'), reasoning,
          m.caps.efforts ? h('span', { title: 'Effort levels this model accepts (from the provider)' }, `efforts: ${m.caps.efforts.join(' / ')}`) : null,
          h('label', { class: 'inline' }, sampling, ' accepts temperature')));
    });
    const lists = Object.entries(modelLists).map(([cid, list]) => h('datalist', { id: 'ml-' + cid }, ...list.map((x) => h('option', { value: x.id }, x.name))));
    const add = h('button', { class: 'small', disabled: !st.connections.length, onclick: () => { const c = st.connections[0]; st.models.push({ id: newSettingsId('m'), label: '', providerId: c.id, model: '', caps: capsForPreset(c.preset) }); paint(); } }, '+ Add model');
    return h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Models'),
      h('div', { class: 'sub', style: 'margin-bottom:10px' }, 'The models your tiers can use. "List models" under a provider fills the model id suggestions and the capabilities.'),
      ...rows, ...lists, add);
  }

  function providersCard() {
    const blocks = st.connections.map((c) => {
      const used = st.models.some((m) => m.providerId === c.id);
      const p = presets[c.preset] || presets.custom;
      const preset = h('select', { onchange: (e) => {
        const old = presets[c.preset] || presets.custom; const next = presets[e.target.value];
        if (!c.baseUrl || c.baseUrl === old.baseUrl) c.baseUrl = next.baseUrl;
        if (!c.label || c.label === old.label) c.label = next.label;
        c.preset = e.target.value; c.kind = next.kind; paint();
      } }, ...Object.entries(presets).map(([k, v]) => opt(k, v.label, c.preset)));
      const label = h('input', { value: c.label, placeholder: 'name', oninput: (e) => (c.label = e.target.value) });
      const baseUrl = h('input', { value: c.baseUrl, placeholder: p.baseUrl || 'https://…/v1', oninput: (e) => (c.baseUrl = e.target.value) });
      const apiKey = h('input', { type: 'password', value: c.apiKey, placeholder: c.configured ? `saved (${c.hint}) — leave blank to keep` : p.keyOptional ? 'optional for local servers' : 'paste your API key', oninput: (e) => (c.apiKey = e.target.value) });
      const result = h('div', { class: 'sub' });
      const say = (ok, text) => { result.className = ok === null ? 'sub' : ok ? 'sub ok' : 'sub err'; result.replaceChildren(text); };
      const firstModel = st.models.find((m) => m.providerId === c.id && m.model.trim());
      const test = h('button', { class: 'small', onclick: async () => {
        say(null, 'testing…');
        try { const r = await api.post('/api/settings/test', { ...connTarget(c), model: firstModel?.model }); say(r.ok, r.ok ? `✓ OK (${r.latencyMs}ms · ${r.model})` : `✗ ${r.error}`); }
        catch (e) { say(false, '✗ ' + e.message); }
      } }, 'Test');
      const list = c.kind === 'openai_compat' && h('button', { class: 'small', onclick: async () => {
        say(null, 'listing models…');
        try {
          const r = await api.post('/api/settings/models', connTarget(c));
          if (!r.ok) return say(false, '✗ ' + r.error);
          modelLists[c.id] = r.models; paint();
        } catch (e) { say(false, '✗ ' + e.message); }
      } }, modelLists[c.id] ? `${modelLists[c.id].length} models listed` : 'List models');
      const limitsBox = h('div', { class: 'limits' });
      const limits = c.preset === 'openrouter' && c.configured && h('button', { class: 'small', onclick: async () => {
        limitsBox.replaceChildren(h('span', { class: 'sub' }, 'checking…'));
        try {
          const r = await api.get('/api/settings/limits/' + encodeURIComponent(c.id));
          if (!r.ok) { limitsBox.replaceChildren(h('span', { class: 'sub err' }, '✗ ' + (r.error || 'failed'))); return; }
          const k = r.key || {};
          const fmt = (n) => (typeof n === 'number' ? '$' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : String(n ?? '—'));
          const free = k.free_model_daily_requests;
          const rows = [
            ['credits', k.limit == null ? `${fmt(k.usage)} used · no limit` : `${fmt(k.limit_remaining)} remaining of ${fmt(k.limit)}`],
            ['usage', `today ${fmt(k.usage_daily)} · week ${fmt(k.usage_weekly)} · month ${fmt(k.usage_monthly)}`],
            ...(free ? [['free models today', `${free.used ?? '?'} / ${free.limit ?? '?'} requests (${free.remaining ?? '?'} left)`]] : []),
            ['tier', k.is_free_tier ? 'free tier' : 'paid'],
          ];
          limitsBox.replaceChildren(...rows.map(([a, b]) => h('div', { class: 'kv-row' }, h('span', { class: 'kv-key' }, a), h('span', { class: 'kv-val' }, b))));
        } catch (e) { limitsBox.replaceChildren(h('span', { class: 'sub err' }, '✗ ' + e.message)); }
      } }, 'Check limits');
      const reqs = usage[c.id] || 0;
      const rm = h('button', { class: 'link', disabled: used, title: used ? 'Models use this provider' : '', onclick: () => { st.connections = st.connections.filter((x) => x !== c); paint(); } }, 'remove');
      return h('div', { class: 'set-block' },
        h('div', { class: 'conn-head' }, preset, label, rm),
        h('label', {}, 'Base URL'), baseUrl, h('label', {}, 'API key'), apiKey,
        h('div', { class: 'row', style: 'margin-top:8px; gap:8px; flex-wrap:wrap; align-items:center' }, test, list, limits, h('span', { class: 'sub' }, `${reqs} request${reqs === 1 ? '' : 's'} today`)),
        result, limitsBox);
    });
    const pick = h('select', {}, ...Object.entries(presets).map(([k, v]) => opt(k, v.label, 'deepseek')));
    const add = h('button', { class: 'small', onclick: () => {
      const k = pick.value, p = presets[k];
      const taken = new Set(st.connections.map((c) => c.id));
      st.connections.push({ id: taken.has(k) ? newSettingsId('c') : k, label: p.label, kind: p.kind, preset: k, baseUrl: p.baseUrl, apiKey: '', configured: false, hint: '' });
      paint();
    } }, '+ Add provider');
    return h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Providers ', helpLink('providers')),
      h('div', { class: 'sub' }, 'API connections. You can have several, e.g. DeepSeek and OpenRouter at once. Keys stay on this server.'),
      ...blocks, h('div', { class: 'row', style: 'margin-top:12px; gap:8px' }, pick, add));
  }

  // One-click starting point (docs/12 §4.3). Only edits this page; nothing is saved until "Save settings".
  function applySuggestedSetup() {
    let ds = st.connections.find((c) => c.preset === 'deepseek');
    if (!ds) {
      ds = { id: conn('deepseek') ? newSettingsId('c') : 'deepseek', label: 'DeepSeek', kind: 'openai_compat', preset: 'deepseek', baseUrl: presets.deepseek.baseUrl, apiKey: '', configured: false, hint: '' };
      st.connections.push(ds);
    }
    const ensure = (model) => {
      let m = st.models.find((x) => x.providerId === ds.id && x.model === model);
      if (!m) { m = { id: newSettingsId('m'), label: model, providerId: ds.id, model, caps: capsForPreset('deepseek') }; st.models.push(m); }
      return m;
    };
    const pro = ensure('deepseek-v4-pro'), flash = ensure('deepseek-flash');
    const tier = (id, label) => st.tiers.find((t) => t.id === id) || st.tiers.find((t) => t.label === label);
    const set = (t, m, reasoning) => { if (t) Object.assign(t, { modelId: m.id, reasoning, temperature: undefined, effort: undefined }); };
    set(tier('heavy', 'Heavy'), pro, 'default');
    set(tier('medium', 'Medium'), flash, 'off');
    set(tier('light', 'Light'), flash, 'off');
    paint();
    status.className = 'sub';
    status.textContent = ds.configured ? 'Suggested setup applied. Review it, then Save settings.' : 'Suggested setup applied. Paste your DeepSeek key under Providers, then Save settings.';
  }

  function paint() { host.replaceChildren(tiersCard(), rolesCard(), modelsCard(), providersCard()); }
  paint();

  const promptCard = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Prompts'),
    h('div', { class: 'sub', style: 'margin-bottom:8px' }, 'Edit the instructions for each AI role.'),
    ...prompts.map((p) => h('div', { class: 'prompt-row', onclick: () => (location.hash = '/settings/prompts/' + encodeURIComponent(p.name)) },
      h('span', {}, p.label), h('span', { class: 'sub' }, p.overridden ? 'customised ›' : 'default ›'))),
    h('div', { class: 'prompt-row', onclick: () => (location.hash = '/settings/seeds') },
      h('span', {}, 'Story-beginning randomizer — seed phrases'), h('span', { class: 'sub' }, seedNote)),
    h('div', { class: 'prompt-row', onclick: () => (location.hash = '/settings/style') },
      h('span', {}, 'Storyteller style — style & rules, verbosity, tone'), h('span', { class: 'sub' }, '›')));

  // Throughput tuning — matters most on slow/free models (see agent bar).
  const concInput = h('input', { type: 'number', step: '1', min: '1', max: '16', value: perf.jobConcurrency, oninput: (e) => (perf.jobConcurrency = parseInt(e.target.value, 10)) });
  const toInput = h('input', { type: 'number', step: '5', min: '10', max: '600', value: Math.round(perf.requestTimeoutMs / 1000), oninput: (e) => (perf.requestTimeoutMs = Math.round(parseFloat(e.target.value) * 1000)) });
  const perfCard = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Performance'),
    h('div', { class: 'sub', style: 'margin-bottom:8px' }, 'Background scribe jobs that run at once, and how long to wait for a model reply. Raise the timeout for slow/free models; lower concurrency if you hit rate limits.'),
    h('div', { class: 'role-row' }, h('div', { class: 'role-name' }, 'Concurrent background jobs'), concInput),
    h('div', { class: 'role-row' }, h('div', { class: 'role-name' }, 'Request timeout (seconds)'), toInput));

  const saveBtn = h('button', { class: 'primary' }, 'Save settings');
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true; status.className = 'sub'; status.textContent = 'saving…';
    const body = {
      connections: st.connections.map((c) => ({ id: c.id, label: c.label, kind: c.kind, preset: c.preset, baseUrl: c.baseUrl, ...(c.apiKey ? { apiKey: c.apiKey } : {}) })),
      models: st.models,
      tiers: st.tiers,
      roleTiers: st.roleTiers,
      performance: perf,
    };
    try {
      const v = await api.put('/api/settings/config', body);
      view = { ...view, ...v }; load(v); paint();
      status.className = 'sub ok'; status.textContent = '✓ saved';
    } catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
    saveBtn.disabled = false;
  });

  app.replaceChildren(
    topbar(backToStoryBtn(), h('button', { class: 'ghost small', onclick: () => (location.hash = '/') }, '← Home')),
    h('div', { class: 'scroll' }, h('div', { class: 'container' },
      h('h2', {}, 'Settings'),
      host, perfCard,
      h('div', { class: 'save-bar save-row', style: 'margin:4px 0 16px' }, saveBtn, status),
      promptCard,
    )),
  );
}

async function renderPromptEditor(name) {
  app.replaceChildren(topbar(), h('div', { class: 'scroll' }, h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Loading…'))));
  let data;
  try { data = await api.get('/api/settings/prompts/' + encodeURIComponent(name)); }
  catch { location.hash = '/settings'; return; }
  const ta = h('textarea', { rows: '24', style: 'font-family:ui-monospace,monospace; font-size:13px' }, data.content);

  // Feature 7: a readable preview of the template (markdown-lite, placeholders
  // highlighted) so prompts can be reviewed without parsing the source.
  const preview = h('div', { class: 'prompt-preview prose gone' });
  function renderPreview() {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let html = esc(ta.value);
    html = html
      .replace(/^###\s+(.+)$/gm, '<h5>$1</h5>')
      .replace(/^##\s+(.+)$/gm, '<h4>$1</h4>')
      .replace(/^#\s+(.+)$/gm, '<h3>$1</h3>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/^-\s+/gm, '• ')
      .replace(/\{\{(\w+)\}\}/g, '<span class="var">$1</span>');
    preview.innerHTML = html;
  }
  const previewBtn = h('button', { class: 'ghost' }, 'Preview');
  previewBtn.addEventListener('click', () => {
    const showing = !preview.classList.contains('gone');
    if (showing) { preview.classList.add('gone'); ta.classList.remove('gone'); previewBtn.textContent = 'Preview'; }
    else { renderPreview(); preview.classList.remove('gone'); ta.classList.add('gone'); previewBtn.textContent = 'Edit'; }
  });

  const status = h('span', { class: 'sub' });
  const saveBtn = h('button', { class: 'primary' }, 'Save prompt');
  saveBtn.addEventListener('click', async () => {
    status.textContent = 'saving…';
    try { await api.put('/api/settings/prompts/' + encodeURIComponent(name), { content: ta.value }); status.className = 'sub ok'; status.textContent = '✓ saved'; }
    catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
  });
  const resetBtn = h('button', { class: 'ghost' }, 'Reset to default');
  resetBtn.addEventListener('click', async () => {
    if (!confirm('Reset this prompt to the built-in default?')) return;
    await api.del('/api/settings/prompts/' + encodeURIComponent(name));
    ta.value = data.default; status.className = 'sub'; status.textContent = 'reset to default';
  });

  app.replaceChildren(
    topbar(backToStoryBtn(), h('button', { class: 'ghost small', onclick: () => (location.hash = '/settings') }, '← Settings')),
    h('div', { class: 'scroll' }, h('div', { class: 'container' },
      h('h2', {}, 'Prompt: ' + name),
      h('div', { class: 'sub', style: 'margin-bottom:8px' }, 'Placeholders like {{genre}} are filled by the engine — leave them intact.'),
      ta, preview,
      h('div', { class: 'save-bar', style: 'margin-top:12px' }, saveBtn, resetBtn, previewBtn, status),
    )),
  );
}

// Story-beginning randomizer: edit the seed phrases the engine rolls from to
// build a random premise. One phrase per line. Lives in settings so it's
// editable in-app (the shipped file is awkward to reach on Termux).
async function renderSeedsEditor() {
  app.replaceChildren(topbar(), h('div', { class: 'scroll' }, h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Loading…'))));
  let data;
  try { data = await api.get('/api/settings/seeds'); }
  catch { location.hash = '/settings'; return; }
  const ta = h('textarea', { rows: '24', style: 'font-family:ui-monospace,monospace; font-size:13px' }, data.content);

  const status = h('span', { class: 'sub' });
  const countOf = (v) => v.split('\n').map((l) => l.trim()).filter(Boolean).length;
  const setCount = () => { status.className = 'sub'; status.textContent = `${countOf(ta.value)} phrases`; };
  ta.addEventListener('input', setCount);

  const saveBtn = h('button', { class: 'primary' }, 'Save phrases');
  saveBtn.addEventListener('click', async () => {
    status.className = 'sub'; status.textContent = 'saving…';
    try { const r = await api.put('/api/settings/seeds', { content: ta.value }); status.className = 'sub ok'; status.textContent = `✓ saved (${r.count} phrases)`; }
    catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
  });
  const resetBtn = h('button', { class: 'ghost' }, 'Reset to default');
  resetBtn.addEventListener('click', async () => {
    if (!confirm('Reset the seed phrases to the built-in default list?')) return;
    try { await api.put('/api/settings/seeds', { content: '' }); ta.value = data.default; setCount(); status.className = 'sub'; status.textContent = 'reset to default'; }
    catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
  });

  app.replaceChildren(
    topbar(backToStoryBtn(), h('button', { class: 'ghost small', onclick: () => (location.hash = '/settings') }, '← Settings')),
    h('div', { class: 'scroll' }, h('div', { class: 'container' },
      h('h2', {}, 'Story-beginning randomizer'),
      h('div', { class: 'sub', style: 'margin-bottom:8px' }, 'One seed phrase per line. The engine rolls 5 at random and a model weaves them into a premise. Blank lines are ignored; leave empty and reset to use the built-in list.'),
      ta,
      h('div', { class: 'save-bar', style: 'margin-top:12px' }, saveBtn, resetBtn, status),
    )),
  );
  setCount();
}

// Storyteller style: view/edit the burned-in prompt insertions behind the
// {{verbosity}} and {{tone}} variables. Verbosity has one instruction string
// per step (1–5); tone is the default narrator voice for new stories.
async function renderStyleEditor() {
  app.replaceChildren(topbar(), h('div', { class: 'scroll' }, h('div', { class: 'container' }, h('div', { class: 'empty' }, 'Loading…'))));
  let data;
  try { data = await api.get('/api/settings/style'); }
  catch { location.hash = '/settings'; return; }
  const STEPS = ['1', '2', '3', '4', '5'];
  const LABELS = { 1: 'terse', 2: 'brief', 3: 'balanced', 4: 'rich', 5: 'expansive' };

  const vInputs = {};
  const vRows = STEPS.map((s) => {
    const ta = h('textarea', { rows: '2', style: 'font-family:ui-monospace,monospace; font-size:13px' }, data.verbosity[s] || '');
    vInputs[s] = ta;
    return h('div', { class: 'opt-block' }, h('div', { class: 'sub' }, `Verbosity ${s} — ${LABELS[s]}`), ta);
  });
  const toneIn = h('input', { value: data.tone || '', placeholder: data.toneDefault });
  const guideIn = h('textarea', { rows: '8', placeholder: GUIDE_PLACEHOLDER }, data.guidelines || '');

  const status = h('span', { class: 'sub' });
  const saveBtn = h('button', { class: 'primary' }, 'Save style');
  saveBtn.addEventListener('click', async () => {
    status.className = 'sub'; status.textContent = 'saving…';
    const verbosity = Object.fromEntries(STEPS.map((s) => [s, vInputs[s].value]));
    try { await api.put('/api/settings/style', { verbosity, tone: toneIn.value, guidelines: guideIn.value }); status.className = 'sub ok'; status.textContent = '✓ saved'; }
    catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
  });
  const resetBtn = h('button', { class: 'ghost' }, 'Reset verbosity and tone');
  resetBtn.addEventListener('click', async () => {
    if (!confirm('Reset verbosity strings and default tone to the built-in defaults?')) return;
    try {
      await api.put('/api/settings/style', { verbosity: {}, tone: '' });
      for (const s of STEPS) vInputs[s].value = data.verbosityDefault[s];
      toneIn.value = data.toneDefault;
      status.className = 'sub'; status.textContent = 'reset to defaults';
    } catch (e) { status.className = 'sub err'; status.textContent = '✗ ' + e.message; }
  });

  app.replaceChildren(
    topbar(backToStoryBtn(), h('button', { class: 'ghost small', onclick: () => (location.hash = '/settings') }, '← Settings')),
    h('div', { class: 'scroll' }, h('div', { class: 'container' },
      h('h2', {}, 'Storyteller style'),
      h('h3', {}, 'Style and rules for the narrator ', helpLink('style-rules')),
      h('div', { class: 'sub', style: 'margin-bottom:6px' }, 'How the story should be written and any rules the narrator must follow. Every Minds story uses this from its next round on, unless it has its own in Story options.'),
      guideIn,
      h('h3', {}, 'Verbosity'),
      h('div', { class: 'sub', style: 'margin-bottom:8px' }, 'Reply-length instruction per verbosity step (the slider in Story options picks which one). The storyteller prompt inserts the chosen string as {{verbosity}}.'),
      ...vRows,
      h('h3', {}, 'Default tone'),
      h('div', { class: 'sub', style: 'margin-bottom:6px' }, 'The narrator voice ({{tone}}) for new stories. Each story can override this in its Story options. Built-in default: ' + data.toneDefault),
      toneIn,
      h('div', { class: 'save-bar', style: 'margin-top:14px' }, saveBtn, resetBtn, status),
    )),
  );
}

route();
