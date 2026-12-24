// Envies' page (SPEC §2, §3): the lists by kind, a list's entries with the quick add, the check, the editor and the
// reorder, the reward pool. Every write is an outbox event (the kit's /kit/outbox.js, hub-apps ADR-028): applied to
// the page's state at once (web/logic.js applyLocal), queued in IndexedDB, sent to POST /api/events now or once the
// network is back. The DOM is built from nodes, never from HTML strings: a title is text, whatever it holds.
import { createOutbox, indexedDbStore, jsonSender, memoryStore } from '/kit/outbox.js';
import { ApiError, createApi } from './api.js';
import {
  addDays,
  agenda,
  AGENDA_KINDS,
  agendaSections,
  allEntries,
  applyLocal,
  clearListEvent,
  daysLeft,
  deleteEntryEvent,
  deleteListEvent,
  draftProblem,
  dropTarget,
  fieldsOf,
  goalState,
  groupLists,
  isDone,
  isoWeekday,
  KIND_FIELDS,
  KIND_IDS,
  KINDS,
  localDay,
  moveTarget,
  newEntryEvent,
  newListEvent,
  newYearDraft,
  num,
  parseAmount,
  parseQuickAdd,
  present,
  PRIORITIES,
  progressEvent,
  readDraft,
  readHidden,
  REVIEW_STATES,
  reviewState,
  RHYTHMS,
  rewardChoices,
  rewardCondition,
  routineProblem,
  rowChecked,
  STATUSES,
  streakCount,
  streaks,
  summary,
  syncLabel,
  togglePatch,
  updateEntryEvent,
  updateListEvent,
  visibleEntries,
  WEEKDAYS,
  whenLabel,
  yearDefault,
  yearEvents,
  yearListName,
  yearOffer,
  yearReview,
} from './logic.js';
import { deviceLabel, passkeysAvailable, registerPasskey, signInWithPasskey } from './passkey.js';

const api = createApi();
const $ = (id) => document.getElementById(id);
const newId = () => crypto.randomUUID();

const outbox = createOutbox({
  send: jsonSender('/api/events'),
  store: 'indexedDB' in globalThis ? indexedDbStore('envies-outbox') : memoryStore(),
});

let state = { lists: [], entries: {} };
const ui = { screen: 'home', listId: null, open: null, where: null, showDone: true, online: navigator.onLine, pending: 0, me: null };

// --- small DOM helpers ---

/** An element with its attributes (on* are listeners) and children (strings are text). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of present(children)) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** An element's children replaced, without what a condition left (logic.js present): never the text « undefined ». */
const fill = (el, ...children) => el.replaceChildren(...present(children));

function banner(text) {
  const b = $('banner');
  b.textContent = text || '';
  b.hidden = !text;
}

// --- sync ---

async function refreshPending() {
  ui.pending = (await outbox.pending()).length;
  const s = $('sync');
  s.textContent = syncLabel(ui);
  s.dataset.state = ui.online ? (ui.pending ? 'sending' : 'ok') : 'offline';
}

async function reload() {
  try {
    const loaded = await api.load();
    ui.online = !loaded.offline;
    // what still waits in the outbox is laid again over the server's state
    let next = { lists: loaded.lists, entries: loaded.entries };
    for (const e of await outbox.pending()) next = applyLocal(next, e);
    state = next;
    if (!loaded.offline) api.saveSnapshot(state);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return showSignIn();
    banner(e.message);
  }
  if (ui.listId && !state.lists.some((l) => l.id === ui.listId)) go('home');
  render();
  refreshPending();
}

let flushing = null;
// a change queued while a sending runs is not in it: one more sending follows, else it waits for the next change
let flushAgain = false;
function flush() {
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushing = outbox
    .flush()
    .then(async (r) => {
      ui.online = true;
      if (r.refused.length) {
        banner(`${r.refused.length} changement(s) refusé(s) par le serveur : ${r.refused.map((x) => x.error).filter(Boolean).join(' ; ')}`);
        await reload();
      }
      if (r.sent.length && !r.left) api.saveSnapshot(state);
    })
    .catch(() => {
      ui.online = false;
    })
    .finally(() => {
      flushing = null;
      refreshPending();
      if (flushAgain) {
        flushAgain = false;
        if (ui.online) flush();
      }
    });
  return flushing;
}

/** A change: applied here at once, kept in the outbox, sent when it can be. */
async function act(event) {
  await actAll([event]);
}

/** Several changes at once (the year's setting): applied in order, queued in order, then one sending. */
async function actAll(events) {
  for (const event of events) state = applyLocal(state, event);
  api.saveSnapshot(state);
  render();
  for (const event of events) await outbox.add(event);
  await refreshPending();
  flush();
}

// --- navigation ---

function go(screen, listId = null) {
  ui.screen = screen;
  ui.listId = listId;
  ui.open = null;
  document.body.dataset.screen = screen;
  for (const [id, s] of [['go-agenda', 'agenda'], ['go-rewards', 'rewards'], ['go-account', 'account']]) {
    if (screen === s) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  render();
  if (screen === 'rewards') renderRewards();
  if (screen === 'account') renderAccount();
  if (screen === 'agenda') loadExternes();
}

/** Opens « Mon année <year> » (the year offered, or the default one). */
function goYear(year = yearDefault(localDay(new Date()))) {
  ui.year = year;
  go('annee');
}

// --- the lists ---

/** The year's setting, offered from 20 December to 31 January, reachable at any time below it. */
function renderYearOffer() {
  const today = localDay(new Date());
  const offered = yearOffer(today);
  fill($('year-offer'), offered
    ? h('section', { class: 'year-card' },
      h('b', {}, `Mon année ${offered}`),
      h('span', {}, 'Faire le bilan, fixer tes résolutions et tes routines.'),
      h('button', { class: 'btn primary small', type: 'button', onclick: () => goYear(offered) }, 'Commencer'))
    : h('button', { class: 'btn small year-link', type: 'button', onclick: () => goYear() }, `Mon année ${yearDefault(today)}…`));
}

function renderSide() {
  renderYearOffer();
  const groups = groupLists(state.lists);
  fill($('groups'),
    ...(groups.length
      ? groups.map((g) =>
          h('section', { class: 'group' }, h('h2', {}, g.label), h('ul', {}, g.lists.map((l) =>
            h('li', {}, h('button', { class: 'list-link', type: 'button', 'aria-current': ui.listId === l.id ? 'true' : null, onclick: () => go('list', l.id) },
              h('span', {}, l.name), h('span', { class: 'n' }, l.open ?? 0)))))))
      : [h('p', { class: 'empty' }, 'Aucune liste : crée la première ci-dessous.')]),
  );
}

function renderList() {
  const list = state.lists.find((l) => l.id === ui.listId);
  if (!list) return renderHomeView();
  const entries = state.entries[list.id] || [];
  const shown = visibleEntries(entries, { showDone: ui.showDone });
  const ordered = [...entries].sort((a, b) => a.position - b.position);
  const sorted = state.lists.slice().sort((a, b) => a.position - b.position);
  const at = sorted.findIndex((l) => l.id === list.id);

  const quick = h('form', { class: 'quick', onsubmit: (ev) => {
    ev.preventDefault();
    const input = ev.target.elements.q;
    const parsed = parseQuickAdd(list.kind, input.value);
    if (!parsed) return;
    act(newEntryEvent(list.id, parsed, newId));
    // the view was drawn again: the next line goes in its new field
    $('view').querySelector('.quick input')?.focus();
  } }, h('input', { name: 'q', placeholder: KINDS[list.kind].hint, 'aria-label': `Ajouter un ${KINDS[list.kind].one}`, maxlength: 240, autocomplete: 'off' }), h('button', { class: 'btn primary', type: 'submit' }, 'Ajouter'));

  const rows = shown.map((e) => entryRow(e, shown, ordered));
  fill($('view'),
    h('div', { class: 'view-head' },
      h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'),
      h('h1', {}, list.name, h('span', { class: 'kind' }, KINDS[list.kind].label))),
    quick,
    KINDS[list.kind].note && h('p', { class: 'mute note' }, KINDS[list.kind].note),
    rows.length ? h('ul', { class: 'entries' }, rows) : h('p', { class: 'empty' }, entries.length ? 'Tout est fait.' : 'Rien pour l\'instant.'),
    h('div', { class: 'toolbar' },
      h('label', {}, h('input', { type: 'checkbox', checked: ui.showDone, onchange: (ev) => { ui.showDone = ev.target.checked; render(); } }), 'Afficher les faits'),
      list.kind === 'courses' && h('button', { class: 'btn small', type: 'button', onclick: () => act(clearListEvent(list.id)) }, 'Vider les cochés'),
      h('button', { class: 'btn small', type: 'button', disabled: at <= 0, onclick: () => act(updateListEvent(list.id, { position: at - 1 })) }, 'Monter la liste'),
      h('button', { class: 'btn small', type: 'button', disabled: at >= sorted.length - 1, onclick: () => act(updateListEvent(list.id, { position: at + 1 })) }, 'Descendre la liste'),
      h('button', { class: 'btn small', type: 'button', onclick: () => renameList(list) }, 'Renommer'),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => {
        if (confirm(`Supprimer la liste « ${list.name} » et ses ${entries.length} entrée(s) ?`)) {
          act(deleteListEvent(list.id));
          go('home');
        }
      } }, 'Supprimer la liste')),
  );
}

function renameList(list) {
  const name = prompt('Nouveau nom de la liste', list.name);
  if (name && name.trim() && name.trim() !== list.name) act(updateListEvent(list.id, { name: name.trim().slice(0, 80) }));
}

let dragged = null;

function entryRow(e, shown, ordered) {
  const up = moveTarget(shown, e.id, -1, ordered);
  const down = moveTarget(shown, e.id, +1, ordered);
  const li = h('li', { class: `entry${isDone(e) ? ' done' : ''}`, draggable: 'true', 'data-id': e.id },
    h('div', { class: 'row' },
      h('input', { type: 'checkbox', checked: rowChecked(e), 'aria-label': e.kind === 'routines' ? `${e.titre} : fait aujourd'hui` : `${e.titre} : fait`, onchange: () => act(updateEntryEvent(e.id, togglePatch(e))) }),
      h('button', { class: 'title', type: 'button', 'aria-expanded': ui.open === e.id ? 'true' : 'false', onclick: () => { ui.open = ui.open === e.id ? null : e.id; render(); } },
        h('b', {}, e.titre),
        summary(e) && h('small', {}, summary(e)),
        e.tags.length > 0 && h('span', { class: 'tagline' }, e.tags.map((t) => h('span', {}, `#${t}`)))),
      e.priorite === 'haute' && h('span', { class: 'badge haute' }, 'prioritaire'),
      e.recompense && h('span', { class: 'badge reward', title: 'Récompense possible' }, 'récompense'),
      h('span', { class: 'move' },
        h('button', { type: 'button', 'aria-label': 'Monter', disabled: up === null, onclick: () => act(updateEntryEvent(e.id, { position: up })) }, '▲'),
        h('button', { type: 'button', 'aria-label': 'Descendre', disabled: down === null, onclick: () => act(updateEntryEvent(e.id, { position: down })) }, '▼'))),
    e.kind === 'objectifs' && e.statut === 'ouvert' && goalPanel(e),
    e.kind === 'routines' && e.statut === 'ouvert' && routinePanel(e),
    ui.open === e.id && editor(e));
  li.addEventListener('dragstart', (ev) => { dragged = e.id; li.classList.add('dragging'); ev.dataTransfer.effectAllowed = 'move'; });
  li.addEventListener('dragend', () => { dragged = null; li.classList.remove('dragging'); });
  li.addEventListener('dragover', (ev) => { if (dragged && dragged !== e.id) { ev.preventDefault(); li.classList.add('over'); } });
  li.addEventListener('dragleave', () => li.classList.remove('over'));
  li.addEventListener('drop', (ev) => {
    ev.preventDefault();
    li.classList.remove('over');
    if (dragged && dragged !== e.id) act(updateEntryEvent(dragged, { position: dropTarget(ordered, e.id) }));
  });
  return li;
}

// --- a goal's panel (SPEC §2): the bar, « +1 », « Où j'en suis », the steps; reached is shown, the owner closes ---

function goalPanel(e) {
  const f = fieldsOf('objectifs', e.fields);
  const { ratio, reached } = goalState(f);
  const left = daysLeft(f.echeance, new Date().toISOString().slice(0, 10));
  const unit = f.unite ? ` ${f.unite}` : '';
  const where = ui.where === e.id;
  // a goal of steps alone has no amount to move
  const measured = f.cible !== null || f.etapes.length === 0;
  return h('div', { class: `goal${reached ? ' reached' : ''}` },
    ratio !== null && h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100), 'aria-label': `${e.titre} : ${Math.round(ratio * 100)} %` },
      h('span', { style: `width:${Math.round(ratio * 100)}%` })),
    h('div', { class: 'goal-line' },
      measured && h('span', { class: 'amount' }, f.cible !== null ? `${num(f.actuel)} / ${num(f.cible)}${unit}` : `${num(f.actuel)}${unit}`),
      left !== null && h('span', { class: `mute${left < 0 ? ' late' : ''}` }, left < 0 ? `échéance passée de ${-left} j` : left === 0 ? 'échéance aujourd\'hui' : `${left} j restants`),
      measured && h('span', { class: 'goal-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => act(progressEvent(e.id, { add: 1 })) }, '+1'),
        h('button', { class: 'btn small', type: 'button', 'aria-expanded': where ? 'true' : 'false', onclick: () => { ui.where = where ? null : e.id; render(); if (!where) $('view').querySelector('.where input')?.focus(); } }, 'Où j\'en suis'))),
    where && h('form', { class: 'where quick', onsubmit: (ev) => {
      ev.preventDefault();
      const n = parseAmount(ev.target.elements.amount.value);
      if (n === null) return banner('Un nombre à partir de 0, par exemple 3 ou 2,5.');
      banner('');
      ui.where = null;
      act(progressEvent(e.id, { set: n }));
    } }, h('input', { name: 'amount', inputmode: 'decimal', 'aria-label': `Où j'en suis${unit}`, value: f.actuel, autocomplete: 'off' }), h('button', { class: 'btn primary small', type: 'submit' }, 'OK')),
    f.etapes.length > 0 && h('ul', { class: 'steps' }, f.etapes.map((s, i) => h('li', { class: s.fait ? 'fait' : '' },
      h('input', { type: 'checkbox', checked: s.fait, 'aria-label': `${s.texte} : fait`, onchange: (ev) => act(progressEvent(e.id, { step: i, fait: ev.target.checked })) }),
      h('span', {}, s.texte),
      s.date && h('small', { class: `mute${!s.fait && s.date < localDay(new Date()) ? ' late' : ''}` }, whenLabel(s.date, localDay(new Date())))))),
    reached && h('div', { class: 'goal-line' },
      h('b', {}, 'Objectif atteint.'),
      h('button', { class: 'btn small primary', type: 'button', onclick: () => act(updateEntryEvent(e.id, { statut: 'fait' })) }, 'Le clore')),
    f.recompenseId && rewardLine(f, 'une fois l\'objectif atteint'),
  );
}

/** A goal's or a routine's reward: unlocked (and when), or what it waits on. */
function rewardLine(f, waits) {
  const reward = allEntries(state).find((x) => x.id === f.recompenseId);
  if (!reward) return h('div', { class: 'goal-line mute' }, 'La récompense a été supprimée : choisis-en une autre dans la fiche.');
  if (f.debloque) {
    return h('div', { class: 'goal-line unlocked' }, h('b', {}, `Récompense débloquée le ${new Date(`${f.debloque}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })} : `), h('span', {}, reward.titre));
  }
  return h('div', { class: 'goal-line mute' }, `Récompense : « ${reward.titre} », ${waits}.`);
}

// --- a routine's panel (SPEC §4.1): today's check-in, the streak and the best, the last seven days, the reward ---

function routinePanel(e) {
  const f = fieldsOf('routines', e.fields);
  const today = localDay(new Date());
  const yesterday = addDays(today, -1);
  const s = streaks(f, today);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(today, i - 6));
  const slot = (d) => f.rythme !== 'jours' || f.jours.includes(isoWeekday(d));
  const left = f.palier !== null ? Math.max(0, f.palier - s.current) : null;
  return h('div', { class: 'goal routine' },
    h('div', { class: 'goal-line' },
      h('span', { class: 'amount' }, `Série : ${streakCount(s.current, s.unit)}`),
      h('span', { class: 'mute' }, `record ${streakCount(s.best, s.unit)}`),
      s.week !== null && h('span', { class: 'mute' }, `cette semaine ${s.week}/${f.fois ?? 1}`),
      h('span', { class: 'goal-actions' },
        !f.checkins.includes(yesterday) && slot(yesterday) && h('button', { class: 'btn small', type: 'button', title: 'Un oubli : cocher hier', onclick: () => act(progressEvent(e.id, { checkin: yesterday, fait: true })) }, 'Hier aussi'),
        h('button', { class: `btn small${s.today ? '' : ' primary'}`, type: 'button', 'aria-pressed': s.today ? 'true' : 'false', onclick: () => act(progressEvent(e.id, { checkin: today, fait: !s.today })) }, s.today ? 'Annuler aujourd\'hui' : 'Fait aujourd\'hui'))),
    h('ol', { class: 'days', 'aria-label': 'Les sept derniers jours' }, days.map((d) => h('li', {
      class: [f.checkins.includes(d) ? 'on' : '', slot(d) ? '' : 'off', d === today ? 'today' : ''].filter(Boolean).join(' ') || null,
      title: `${new Date(`${d}T00:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}${f.checkins.includes(d) ? ' : fait' : ''}`,
    }, WEEKDAYS[isoWeekday(d)]))),
    f.recompenseId && rewardLine(f, `à ${streakCount(f.palier ?? 0, s.unit)} d'affilée${left ? ` (encore ${streakCount(left, s.unit)})` : ''}`),
  );
}

// --- an entry's editor ---

function field(def, value) {
  const name = `f.${def.key}`;
  if (def.type === 'bool') return h('label', { class: 'check wide' }, h('input', { type: 'checkbox', name, checked: Boolean(value) }), def.label);
  if (def.type === 'select') {
    return h('label', {}, def.label, h('select', { name }, Object.entries(def.options).map(([k, label]) => h('option', { value: k, selected: k === value }, label))));
  }
  if (def.type === 'steps') return stepsEditor(def, value || []);
  if (def.type === 'weekdays') {
    return h('fieldset', { class: 'wide weekdays', 'data-weekdays': def.key }, h('legend', {}, def.label),
      Object.entries(WEEKDAYS).map(([n, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: n, checked: (value || []).includes(Number(n)) }), label)));
  }
  if (def.type === 'reward') {
    const self = ui.open;
    const choices = rewardChoices(state, self);
    const current = value && !choices.some((c) => c.id === value) ? allEntries(state).find((x) => x.id === value) : null;
    return h('label', { class: 'wide' }, def.label, h('select', { name },
      h('option', { value: '' }, choices.length || current ? '(aucune)' : '(aucune : marque d\'abord une entrée « récompense possible »)'),
      [...(current ? [current] : []), ...choices].map((c) => h('option', { value: c.id, selected: c.id === value }, c.titre))));
  }
  const type = def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text';
  return h('label', {}, def.label, h('input', { name, type, value: value ?? '', step: def.type === 'number' ? 'any' : null, min: def.type === 'number' ? 0 : null }));
}

/** A checklist (a trip's ideas, a goal's steps): kept in the editor until it is saved. */
function stepsEditor(def, steps) {
  const items = steps.map((s) => ({ ...s }));
  const box = h('div', { class: 'wide', 'data-steps': def.key });
  box.steps = items;
  const draw = () => {
    fill(box,
      h('span', { class: 'mute' }, def.label),
      h('ul', { class: 'steps' }, items.map((s, i) => h('li', { class: s.fait ? 'fait' : '' },
        h('input', { type: 'checkbox', checked: s.fait, 'aria-label': `${s.texte} : fait`, onchange: (ev) => { s.fait = ev.target.checked; draw(); } }),
        h('span', {}, s.texte),
        def.dated && h('input', { type: 'date', class: 'step-date', value: s.date ?? '', 'aria-label': `Date de ${s.texte}`, onchange: (ev) => { if (ev.target.value) s.date = ev.target.value; else delete s.date; } }),
        h('button', { class: 'btn small', type: 'button', 'aria-label': `Retirer ${s.texte}`, onclick: () => { items.splice(i, 1); draw(); } }, '×')))),
      h('div', { class: 'quick' },
        h('input', { 'aria-label': `Ajouter à ${def.label}`, maxlength: 200, placeholder: 'Ajouter…', onkeydown: (ev) => {
          if (ev.key !== 'Enter') return;
          ev.preventDefault();
          const t = ev.target.value.trim();
          if (t) { items.push({ texte: t, fait: false }); draw(); box.querySelector('input:last-of-type')?.focus(); }
        } })),
    );
  };
  draw();
  return box;
}

const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

function editor(e) {
  const f = fieldsOf(e.kind, e.fields);
  const form = h('form', { class: 'editor', onsubmit: (ev) => {
    ev.preventDefault();
    const el = form.elements;
    const fields = {};
    for (const def of KIND_FIELDS[e.kind]) {
      if (def.type === 'steps') fields[def.key] = form.querySelector(`[data-steps="${def.key}"]`).steps;
      else if (def.type === 'weekdays') fields[def.key] = [...form.querySelectorAll(`[data-weekdays="${def.key}"] input:checked`)].map((i) => Number(i.value));
      else if (def.type === 'reward') fields[def.key] = el[`f.${def.key}`].value || null;
      else if (def.type === 'bool') fields[def.key] = el[`f.${def.key}`].checked;
      else if (def.type === 'number') fields[def.key] = numOrNull(el[`f.${def.key}`].value);
      else fields[def.key] = el[`f.${def.key}`].value.trim() || null;
    }
    if (e.kind === 'objectifs' && fields.actuel === null) fields.actuel = 0;
    if (e.kind === 'routines') {
      const problem = routineProblem({ ...e.fields, ...fields });
      if (problem) return banner(problem);
      banner('');
    }
    const patch = {
      titre: el.titre.value.trim() || e.titre,
      note: el.note.value.trim() || null,
      lien: el.lien.value.trim() || null,
      tags: el.tags.value.split(/[,\s]+/).map((t) => t.replace(/^#/, '').trim()).filter(Boolean),
      priorite: el.priorite.value,
      statut: el.statut.value,
      recompense: el.recompense.checked,
      duree: numOrNull(el.duree.value),
      fields,
    };
    ui.open = null;
    act(updateEntryEvent(e.id, patch));
  } },
    h('label', { class: 'wide' }, 'Titre', h('input', { name: 'titre', value: e.titre, maxlength: 200, required: true })),
    KIND_FIELDS[e.kind].map((def) => field(def, f[def.key])),
    h('label', {}, 'Priorité', h('select', { name: 'priorite' }, Object.entries(PRIORITIES).map(([k, l]) => h('option', { value: k, selected: k === e.priorite }, l)))),
    h('label', {}, 'Statut', h('select', { name: 'statut' }, Object.entries(STATUSES).map(([k, l]) => h('option', { value: k, selected: k === e.statut }, l)))),
    h('label', { class: 'wide' }, 'Lien', h('input', { name: 'lien', type: 'url', value: e.lien ?? '', placeholder: 'https://…' })),
    h('label', { class: 'wide' }, 'Tags', h('input', { name: 'tags', value: e.tags.join(', '), placeholder: 'coop, été' })),
    h('label', { class: 'wide' }, 'Note', h('textarea', { name: 'note', maxlength: 4000 }, e.note ?? '')),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'recompense', checked: e.recompense }), 'Récompense possible'),
    h('label', {}, 'Durée (minutes)', h('input', { name: 'duree', type: 'number', min: 1, step: 1, value: e.duree ?? '' })),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', type: 'submit' }, 'Enregistrer'),
      e.lien && h('a', { class: 'btn', href: e.lien, target: '_blank', rel: 'noopener noreferrer' }, 'Ouvrir le lien'),
      h('button', { class: 'btn danger', type: 'button', onclick: () => { if (confirm(`Supprimer « ${e.titre} » ?`)) { ui.open = null; act(deleteEntryEvent(e.id)); } } }, 'Supprimer')),
  );
  return form;
}

// --- the home view (PC: the right column; phone: hidden behind the lists) ---

function renderHomeView() {
  const open = state.lists.reduce((n, l) => n + (l.open ?? 0), 0);
  fill($('view'),
    h('div', { class: 'view-head' }, h('h1', {}, 'Envies', h('span', { class: 'kind' }, `${state.lists.length} liste(s), ${open} entrée(s) ouvertes`))),
    h('p', { class: 'empty' }, state.lists.length ? 'Choisis une liste à gauche.' : 'Crée ta première liste : des courses, des envies d\'achat, des jeux, des expériences, des voyages ou des objectifs.'),
  );
}

// --- the rewards (SPEC §4) ---

async function renderRewards() {
  fill($('view'),h('div', { class: 'view-head' }, h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'), h('h1', {}, 'Récompenses')), h('p', { class: 'mute' }, 'Chargement…'));
  let r;
  try {
    r = await api.get('/api/rewards');
  } catch (e) {
    $('view').lastChild.textContent = e.status === 0 ? 'Hors ligne : les récompenses reviennent avec le réseau.' : e.message;
    return;
  }
  if (ui.screen !== 'rewards') return;
  const busLine = r.bus.available ? (r.bus.connected ? 'App Focus les reçoit sur le bus du hub.' : 'Le bus du hub ne répond pas : App Focus les recevra à son retour.') : 'App Focus ne les reçoit pas : le bus du hub n\'est pas branché sur ce serveur.';
  fill($('view'),
    h('div', { class: 'view-head' }, h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'), h('h1', {}, 'Récompenses', h('span', { class: 'kind', title: r.bus.why || null }, busLine))),
    h('h2', {}, `Le panier (${r.pool.length})`),
    r.pool.length
      ? h('ul', { class: 'pool' }, r.pool.map((p) => h('li', {}, h('span', {}, p.titre), h('small', {}, [p.liste, p.duree ? `${p.duree} min` : null].filter(Boolean).join(' · ')))))
      : h('p', { class: 'empty' }, 'Aucune entrée marquée « récompense possible » : coche-la dans une entrée.'),
    r.locked && r.locked.length > 0 && h('h2', {}, `À débloquer (${r.locked.length})`),
    r.locked && r.locked.length > 0 && h('ul', { class: 'pool' }, r.locked.map((l) => {
      const holder = allEntries(state).find((x) => x.id === l.by.entryId);
      return h('li', {}, h('span', {}, l.titre), h('small', {}, holder ? rewardCondition(holder, localDay(new Date())) : `quand « ${l.by.titre} » l'aura débloquée`));
    })),
    h('h2', {}, 'Derniers choix'),
    r.picks.length
      ? h('ul', { class: 'pool' }, r.picks.map((p) => h('li', {}, h('span', {}, p.titre), h('small', {}, new Date(p.pickedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })))))
      : h('p', { class: 'empty' }, 'Aucun choix encore : App Focus les propose après un Pomodoro terminé.'),
  );
}

// --- the agenda (SPEC §4.1): what comes, when, under what condition, for which reward and why ---

const HIDDEN = 'envies:agenda-masques';
const EXTERNES = 'envies:agenda-externes';

/** The kinds hidden on this device (localStorage), remembered between visits. */
function hiddenKinds() {
  try {
    return readHidden(localStorage.getItem(HIDDEN));
  } catch {
    return [];
  }
}

function setHidden(kinds) {
  try {
    localStorage.setItem(HIDDEN, JSON.stringify(kinds));
  } catch {
    /* storage refused: the filter holds for this visit */
  }
}

/** The external events (the bus's), the last ones kept in the browser for an offline opening. */
async function loadExternes() {
  try {
    const r = await api.get('/api/agenda/externes');
    ui.externes = r.sources || [];
    ui.externesBus = r.bus || null;
    try {
      localStorage.setItem(EXTERNES, JSON.stringify(ui.externes));
    } catch {
      /* not kept */
    }
  } catch {
    try {
      ui.externes = JSON.parse(localStorage.getItem(EXTERNES)) || [];
    } catch {
      ui.externes = [];
    }
  }
  if (ui.screen === 'agenda') renderAgenda();
}

function renderAgenda() {
  const today = localDay(new Date());
  const hidden = hiddenKinds();
  const lines = agenda(state, today, ui.externes || []);
  const counts = Object.fromEntries(Object.keys(AGENDA_KINDS).map((k) => [k, lines.filter((l) => l.kind === k).length]));
  const sections = agendaSections(lines, today, hidden);
  const toggle = (kind, on) => {
    setHidden(on ? hidden.filter((k) => k !== kind) : [...hidden, kind]);
    renderAgenda();
  };
  fill($('view'),
    h('div', { class: 'view-head' },
      h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'),
      h('h1', {}, 'Agenda', h('span', { class: 'kind' }, 'Ce qui arrive, quand, sous quelle condition, pour quelle récompense'))),
    h('fieldset', { class: 'filters' }, h('legend', {}, 'Afficher'),
      Object.entries(AGENDA_KINDS).map(([kind, label]) => h('label', { class: `chip kind-${kind}` },
        h('input', { type: 'checkbox', checked: !hidden.includes(kind), onchange: (ev) => toggle(kind, ev.target.checked) }),
        `${label} (${counts[kind]})`))),
    sections.length
      ? sections.map((s) => h('section', { class: `agenda-section ${s.id}` }, h('h2', {}, s.label), h('ul', { class: 'agenda' }, s.lines.map(agendaLine))))
      : h('p', { class: 'empty' }, lines.length ? 'Tout est masqué : coche un genre ci-dessus.' : 'Rien de daté pour l\'instant : une échéance d\'objectif, une étape datée, une routine ou une récompense à débloquer s\'affichent ici.'),
    counts.externe === 0 && !hidden.includes('externe') && h('p', { class: 'mute note' },
      ui.externesBus && ui.externesBus.available ? 'Aucune sortie à venir reçue du bus (Radar ne les publie pas encore).' : 'Les sorties à venir (Radar) viendront par le bus du hub, qui n\'est pas branché ici.'),
  );
}

function agendaLine(l) {
  const open = () => { if (l.listId) go('list', l.listId); };
  return h('li', { class: `kind-${l.kind}${l.late ? ' late' : ''}` },
    h('span', { class: 'when' }, l.quand),
    h('div', { class: 'what' },
      l.listId ? h('button', { class: 'linkish', type: 'button', onclick: open }, l.titre) : l.lien ? h('a', { href: l.lien, target: '_blank', rel: 'noopener noreferrer' }, l.titre) : h('b', {}, l.titre),
      h('small', {}, [AGENDA_KINDS[l.kind], l.source, l.condition].filter(Boolean).join(' · ')),
      l.recompense && h('small', { class: 'reward' }, l.kind === 'recompense' ? l.recompense : `Récompense : ${l.recompense}`)));
}

// --- the year's setting (SPEC §4.1): last year's review, the resolutions, the routines, then all of it applied ---

const draftKey = (year) => `envies:annee-${year}`;
const YEAR_STEPS = [[1, 'Bilan'], [2, 'Résolutions'], [3, 'Routines'], [4, 'Valider']];

function yearDraft() {
  const year = ui.year ?? yearDefault(localDay(new Date()));
  if (!ui.draft || ui.draft.year !== year) {
    let kept;
    try {
      kept = readDraft(localStorage.getItem(draftKey(year)), year);
    } catch {
      kept = null;
    }
    ui.draft = kept || newYearDraft(state, year);
  }
  return ui.draft;
}

/** The draft changed: kept on the device, drawn again. */
function saveDraft() {
  try {
    localStorage.setItem(draftKey(ui.draft.year), JSON.stringify(ui.draft));
  } catch {
    /* not kept: the flow still works in this visit */
  }
  renderYear();
}

function renderYear() {
  const d = yearDraft();
  const today = localDay(new Date());
  const base = yearDefault(today);
  const steps = h('ol', { class: 'year-steps' }, YEAR_STEPS.map(([n, label]) => h('li', {},
    h('button', { class: 'btn small', type: 'button', 'aria-current': d.step === n ? 'step' : null, onclick: () => { d.step = n; saveDraft(); } }, `${n}. ${label}`))));
  const body = d.step === 1 ? yearReviewStep(d) : d.step === 2 ? yearGoalsStep(d) : d.step === 3 ? yearRoutinesStep(d) : yearApplyStep(d);
  const nav = h('div', { class: 'toolbar' },
    d.step > 1 && h('button', { class: 'btn', type: 'button', onclick: () => { d.step--; saveDraft(); } }, '← Précédent'),
    d.step < 4 && h('button', { class: 'btn primary', type: 'button', onclick: () => { d.step++; saveDraft(); } }, 'Suivant →'));
  fill($('view'),
    h('div', { class: 'view-head' },
      h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'),
      h('h1', {}, `Mon année ${d.year}`, h('span', { class: 'kind' }, 'Le bilan de l\'an passé, puis les résolutions et les routines : tout arrive dans l\'agenda.')),
      h('label', { class: 'year-pick' }, 'Année ', h('select', { onchange: (ev) => { ui.year = Number(ev.target.value); ui.draft = null; renderYear(); } },
        [base - 1, base, base + 1].map((y) => h('option', { value: y, selected: y === d.year }, y))))),
    steps, body, nav);
}

function yearReviewStep(d) {
  const goals = yearReview(state, d.year).filter((e) => d.review[e.id]);
  return h('section', { class: 'year-step' },
    h('h2', {}, `1. Le bilan de ${d.year - 1}`),
    h('p', { class: 'mute' }, 'Pour chaque objectif : atteint, en cours ou abandonné, et ce qui se reporte (une copie repart de zéro, ses étapes non faites, échéance au 31 décembre).'),
    goals.length
      ? h('ul', { class: 'entries' }, goals.map((e) => {
        const r = d.review[e.id];
        return h('li', { class: 'entry review' },
          h('div', { class: 'row' }, h('div', { class: 'title' }, h('b', {}, e.titre), summary(e) && h('small', {}, summary(e))), h('span', { class: 'badge' }, REVIEW_STATES[reviewState(e)])),
          h('div', { class: 'goal-line review-line' },
            h('fieldset', { class: 'chips' }, h('legend', {}, 'Bilan'), Object.entries(REVIEW_STATES).map(([k, label]) => h('label', { class: 'chip' },
              h('input', { type: 'radio', name: `etat-${e.id}`, value: k, checked: r.etat === k, onchange: () => { r.etat = k; saveDraft(); } }), label))),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: r.reporter, onchange: (ev) => { r.reporter = ev.target.checked; saveDraft(); } }), `Reporter en ${d.year}`)));
      }))
      : h('p', { class: 'empty' }, `Aucun objectif de ${d.year - 1} à revoir : passe aux résolutions.`));
}

function rewardSelect(name) {
  const choices = rewardChoices(state, null);
  return h('select', { name }, h('option', { value: '' }, choices.length ? '(aucune)' : '(aucune : marque d\'abord une entrée « récompense possible »)'),
    choices.map((c) => h('option', { value: c.id }, c.titre)));
}

const titleOf = (id) => allEntries(state).find((x) => x.id === id)?.titre;

function yearGoalsStep(d) {
  const stepsBox = stepsEditor({ key: 'etapes', label: 'Étapes (une date en fait un jalon)', dated: true }, []);
  const form = h('form', { class: 'editor year-form', onsubmit: (ev) => {
    ev.preventDefault();
    const el = form.elements;
    const titre = el.titre.value.trim();
    if (!titre) return banner('Une résolution a besoin d\'un titre.');
    const cible = el.cible.value === '' ? null : Number(el.cible.value);
    if (cible !== null && !(cible > 0)) return banner('La cible doit être au-dessus de 0.');
    banner('');
    d.resolutions.push({ titre, cible, unite: el.unite.value.trim() || null, echeance: el.echeance.value || `${d.year}-12-31`, etapes: stepsBox.steps, recompenseId: el.recompenseId.value || null });
    saveDraft();
  } },
    h('label', { class: 'wide' }, 'La résolution', h('input', { name: 'titre', maxlength: 200, placeholder: 'Ex. : Lire 12 livres' })),
    h('label', {}, 'Cible (facultative)', h('input', { name: 'cible', type: 'number', min: 0, step: 'any' })),
    h('label', {}, 'Unité', h('input', { name: 'unite', maxlength: 30, placeholder: 'livres, km…' })),
    h('label', {}, 'Échéance', h('input', { name: 'echeance', type: 'date', value: `${d.year}-12-31` })),
    h('label', {}, 'Sa récompense', rewardSelect('recompenseId')),
    stepsBox,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Ajouter la résolution')));
  const carried = yearReview(state, d.year).filter((e) => d.review[e.id]?.reporter);
  return h('section', { class: 'year-step' },
    h('h2', {}, `2. Les résolutions de ${d.year}`),
    h('p', { class: 'mute' }, 'Des objectifs datés, avec leurs étapes et une récompense chacun, prise dans tes listes (les entrées « récompense possible »).'),
    form,
    (d.resolutions.length > 0 || carried.length > 0) && h('ul', { class: 'pool' },
      carried.map((e) => h('li', {}, h('span', {}, e.titre), h('small', {}, `reporté de ${d.year - 1}`))),
      d.resolutions.map((r, i) => h('li', {},
        h('span', {}, r.titre),
        h('small', {}, [r.cible !== null ? `${num(r.cible)}${r.unite ? ` ${r.unite}` : ''}` : null, `avant ${whenLabel(r.echeance, localDay(new Date()))}`, r.etapes.length ? `${r.etapes.length} étape(s)` : null, r.recompenseId ? `récompense : ${titleOf(r.recompenseId) ?? '?'}` : null].filter(Boolean).join(' · ')),
        h('button', { class: 'btn small', type: 'button', 'aria-label': `Retirer ${r.titre}`, onclick: () => { d.resolutions.splice(i, 1); saveDraft(); } }, '×')))));
}

function yearRoutinesStep(d) {
  const existing = allEntries(state).filter((e) => e.kind === 'routines' && e.statut === 'ouvert');
  const form = h('form', { class: 'editor year-form', onsubmit: (ev) => {
    ev.preventDefault();
    const el = form.elements;
    const r = {
      titre: el.titre.value.trim(),
      rythme: el.rythme.value,
      fois: el.fois.value === '' ? null : Number(el.fois.value),
      jours: [...form.querySelectorAll('[data-weekdays] input:checked')].map((i) => Number(i.value)),
      recompenseId: el.recompenseId.value || null,
      palier: el.palier.value === '' ? null : Number(el.palier.value),
    };
    if (!r.titre) return banner('Une routine a besoin d\'un titre.');
    const problem = routineProblem(r);
    if (problem) return banner(problem);
    banner('');
    d.routines.push(r);
    saveDraft();
  } },
    h('label', { class: 'wide' }, 'La routine', h('input', { name: 'titre', maxlength: 200, placeholder: 'Ex. : Marcher 30 minutes' })),
    h('label', {}, 'Rythme', h('select', { name: 'rythme' }, Object.entries(RHYTHMS).map(([k, l]) => h('option', { value: k }, l)))),
    h('label', {}, 'Fois par semaine (1 à 7)', h('input', { name: 'fois', type: 'number', min: 1, max: 7, step: 1 })),
    h('fieldset', { class: 'wide weekdays', 'data-weekdays': 'jours' }, h('legend', {}, 'Les jours (rythme « certains jours »)'),
      Object.entries(WEEKDAYS).map(([n, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: n }), label))),
    h('label', {}, 'Récompense de série', rewardSelect('recompenseId')),
    h('label', {}, 'Débloquée à (d\'affilée)', h('input', { name: 'palier', type: 'number', min: 1, step: 1 })),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Ajouter la routine')));
  return h('section', { class: 'year-step' },
    h('h2', {}, `3. Les routines de ${d.year}`),
    h('p', { class: 'mute' }, 'Ce qui se répète : chaque jour, N fois par semaine ou certains jours ; une série d\'affilée peut débloquer une récompense.'),
    existing.length > 0 && h('ul', { class: 'pool' }, existing.map((e) => {
      const stop = d.stop.includes(e.id);
      return h('li', {}, h('span', {}, e.titre), h('small', {}, summary(e)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !stop, onchange: (ev) => { d.stop = ev.target.checked ? d.stop.filter((x) => x !== e.id) : [...d.stop, e.id]; saveDraft(); } }), 'La garder'));
    })),
    form,
    d.routines.length > 0 && h('ul', { class: 'pool' }, d.routines.map((r, i) => h('li', {},
      h('span', {}, r.titre),
      h('small', {}, [r.rythme === 'hebdo' ? `${r.fois} fois par semaine` : r.rythme === 'jours' ? r.jours.map((n) => WEEKDAYS[n]).join(', ') : 'chaque jour', r.recompenseId ? `récompense : ${titleOf(r.recompenseId) ?? '?'} à ${r.palier} d'affilée` : null].filter(Boolean).join(' · ')),
      h('button', { class: 'btn small', type: 'button', 'aria-label': `Retirer ${r.titre}`, onclick: () => { d.routines.splice(i, 1); saveDraft(); } }, '×')))));
}

function yearApplyStep(d) {
  const review = Object.values(d.review);
  const carried = review.filter((r) => r.reporter).length;
  const problem = draftProblem(d);
  const events = yearEvents(state, d, newId);
  return h('section', { class: 'year-step' },
    h('h2', {}, '4. Valider'),
    h('ul', { class: 'pool' },
      h('li', {}, h('span', {}, `Bilan de ${d.year - 1}`), h('small', {}, `${review.filter((r) => r.etat === 'atteint').length} atteint(s), ${review.filter((r) => r.etat === 'en-cours').length} en cours, ${review.filter((r) => r.etat === 'abandonne').length} abandonné(s) ; ${carried} reporté(s)`)),
      h('li', {}, h('span', {}, `Résolutions (liste « ${yearListName(d.year)} »)`), h('small', {}, `${d.resolutions.length + carried}`)),
      h('li', {}, h('span', {}, 'Routines'), h('small', {}, `${d.routines.length} nouvelle(s), ${d.stop.length} arrêtée(s)`))),
    problem && h('p', { class: 'banner-inline' }, problem),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn primary', type: 'button', disabled: Boolean(problem) || events.length === 0, onclick: async () => {
        const all = yearEvents(state, d, newId);
        await actAll(all);
        try {
          localStorage.removeItem(draftKey(d.year));
        } catch {
          /* nothing kept */
        }
        ui.draft = null;
        banner(`Mon année ${d.year} : ${all.length} changement(s) enregistré(s). Tout est dans l'agenda.`);
        go('agenda');
      } }, `Valider mon année ${d.year}`),
      h('button', { class: 'btn danger', type: 'button', onclick: () => {
        if (!confirm('Recommencer ce brouillon depuis le début ?')) return;
        ui.draft = newYearDraft(state, d.year);
        saveDraft();
      } }, 'Recommencer')));
}

// --- the account ---

function showSignIn(why = '') {
  $('app').hidden = true;
  $('signin').hidden = false;
  for (const id of ['go-account', 'go-agenda', 'go-rewards', 'sync']) $(id).hidden = true;
  $('signin-why').textContent = why || (passkeysAvailable() ? '' : 'Ce navigateur ne peut pas utiliser de clé d\'accès ici (il faut https ou localhost).');
}

/** The account (passkey mode): its name, its passkeys, one more for this device, the sign-out. */
function renderAccount() {
  const me = ui.me;
  if (!me || me.mode !== 'passkey') return;
  fill($('view'),
    h('div', { class: 'view-head' }, h('button', { class: 'btn small back', type: 'button', onclick: () => go('home') }, '← Listes'), h('h1', {}, me.user.displayName, h('span', { class: 'kind' }, 'Compte'))),
    h('h2', {}, 'Clés d\'accès'),
    h('ul', { class: 'pool' }, (me.passkeys || []).map((p) => h('li', {}, h('span', {}, p.deviceLabel || 'Appareil'), h('small', {}, `créée le ${new Date(p.createdAt).toLocaleDateString('fr-FR')}`)))),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          await registerPasskey(api, { deviceLabel: deviceLabel() });
          ui.me = await api.me();
          banner('Clé d\'accès ajoutée.');
          renderAccount();
        } catch (e) {
          banner(e.message || 'La clé d\'accès n\'a pas abouti.');
        }
      } }, 'Ajouter une clé sur cet appareil'),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        try {
          await api.authPost('logout');
        } finally {
          api.clearSnapshot();
          location.reload();
        }
      } }, 'Se déconnecter')),
  );
}

async function start() {
  try {
    ui.me = await api.me();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return showSignIn();
    // offline: the last state, if this browser has one
    if (!api.readSnapshot()) return banner('Hors ligne, et rien de gardé sur cet appareil : reviens avec le réseau.');
  }
  $('signin').hidden = true;
  $('app').hidden = false;
  $('go-rewards').hidden = false;
  $('go-agenda').hidden = false;
  $('sync').hidden = false;
  $('go-account').hidden = !(ui.me && ui.me.mode === 'passkey');
  await reload();
  flush();
}

// --- wiring ---

function render() {
  renderSide();
  if (ui.screen === 'list') renderList();
  else if (ui.screen === 'home') renderHomeView();
  else if (ui.screen === 'agenda') renderAgenda();
  else if (ui.screen === 'annee') renderYear();
}

fill($('new-list-kind'), ...KIND_IDS.map((k) => h('option', { value: k }, KINDS[k].label)));
$('new-list').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = $('new-list-name').value.trim();
  if (!name) return;
  const event = newListEvent($('new-list-kind').value, name, newId);
  $('new-list-name').value = '';
  act(event);
  go('list', event.list.id);
  $('view').querySelector('.quick input')?.focus();
});
$('go-home').addEventListener('click', () => go('home'));
$('go-rewards').addEventListener('click', () => go('rewards'));
$('go-agenda').addEventListener('click', () => go('agenda'));
$('go-account').addEventListener('click', () => go('account'));
$('signin-passkey').addEventListener('click', async () => {
  try {
    await signInWithPasskey(api);
    await start();
  } catch (e) {
    $('signin-why').textContent = e.message || 'La connexion n\'a pas abouti.';
  }
});
$('signup').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await registerPasskey(api, { displayName: $('signup-name').value.trim(), deviceLabel: deviceLabel() });
    await start();
  } catch (e) {
    $('signin-why').textContent = e.message || 'La création du compte n\'a pas abouti.';
  }
});
outbox.watch(globalThis, () => { ui.online = false; refreshPending(); });
addEventListener('online', () => { ui.online = true; flush().then(reload); });
addEventListener('offline', () => { ui.online = false; refreshPending(); });

start();

// The browser installs the app and opens it offline (hub-apps ADR-028); a refusal (a browser without it) changes nothing.
if ('serviceWorker' in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
