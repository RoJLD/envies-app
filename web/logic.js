// @ts-nocheck -- the page's plain JS: eslint and tests/web.test.ts check it; checkJs is for the kit's tools.
// Envies' page logic, without the DOM (tested by tests/web.test.ts): the kinds and their fields as the page shows them,
// the outbox's events the page makes, and how the page applies one to its own state before the server has it (so a
// change shows at once, offline too). The server checks every event again (src/core/model.ts).

/** The seven kinds (SPEC §2, §4.1): their label, a word for one entry, and the quick add's placeholder. */
export const KINDS = {
  courses: { label: 'Courses', one: 'article', hint: 'Ajouter : « 2 kg farine », « lait #frais »' },
  achats: { label: "Envies d'achat", one: 'envie', hint: 'Ajouter une envie' },
  jeux: { label: 'Jeux', one: 'jeu', hint: 'Ajouter un jeu' },
  experiences: { label: 'Expériences', one: 'expérience', hint: 'Ajouter une expérience' },
  voyages: { label: 'Voyages et aventures', one: 'voyage', hint: 'Ajouter un voyage' },
  objectifs: { label: 'Objectifs', one: 'objectif', hint: 'Ajouter un objectif', note: 'La santé et l\'argent restent hors d\'Envies pour l\'instant.' },
  routines: { label: 'Routines', one: 'routine', hint: 'Ajouter une routine (chaque jour, à régler dans la fiche)', note: 'Coche le jour fait ; la série compte les jours (ou les semaines) d\'affilée.' },
};
export const KIND_IDS = Object.keys(KINDS);

export const PRIORITIES = { haute: 'Haute', normale: 'Normale', basse: 'Basse' };
export const STATUSES = { ouvert: 'Ouvert', fait: 'Fait', abandonne: 'Abandonné' };
export const GAME_STATUSES = { 'a-jouer': 'À jouer', 'en-cours': 'En cours', fini: 'Fini', abandonne: 'Abandonné' };
export const RHYTHMS = { quotidien: 'Chaque jour', hebdo: 'N fois par semaine', jours: 'Certains jours' };
/** The ISO weekdays, 1 (Monday) to 7 (Sunday), as the page writes them. */
export const WEEKDAYS = { 1: 'lun', 2: 'mar', 3: 'mer', 4: 'jeu', 5: 'ven', 6: 'sam', 7: 'dim' };

/**
 * Each kind's own fields as the editor shows them: key, label, type (text, number, bool, select, date, steps,
 * weekdays, reward: another entry of the user's) and, for a select, its options. The defaults are those of the server
 * (src/core/model.ts checkFields).
 */
export const KIND_FIELDS = {
  courses: [
    { key: 'quantite', label: 'Quantité', type: 'text' },
    { key: 'rayon', label: 'Rayon', type: 'text' },
    { key: 'magasin', label: 'Magasin', type: 'text' },
    { key: 'recurrent', label: 'Revient après le vidage (récurrent)', type: 'bool' },
  ],
  achats: [
    { key: 'prix', label: 'Prix indicatif (€)', type: 'number' },
    { key: 'pourQuand', label: 'Pour quand', type: 'text' },
  ],
  jeux: [
    { key: 'plateforme', label: 'Plateforme', type: 'text' },
    { key: 'statut', label: 'Où j\'en suis', type: 'select', options: GAME_STATUSES },
    { key: 'dureeEstimee', label: 'Durée estimée (heures)', type: 'number' },
  ],
  experiences: [
    { key: 'ou', label: 'Où', type: 'text' },
    { key: 'avecQui', label: 'Avec qui', type: 'text' },
    { key: 'saison', label: 'Saison', type: 'text' },
  ],
  voyages: [
    { key: 'destination', label: 'Destination', type: 'text' },
    { key: 'periode', label: 'Période', type: 'text' },
    { key: 'idees', label: 'Idées', type: 'steps' },
  ],
  objectifs: [
    { key: 'cible', label: 'Cible', type: 'number' },
    { key: 'actuel', label: 'Actuel', type: 'number' },
    { key: 'unite', label: 'Unité', type: 'text' },
    { key: 'echeance', label: 'Échéance', type: 'date' },
    { key: 'etapes', label: 'Étapes (une date en fait un jalon de l\'agenda)', type: 'steps', dated: true },
    { key: 'recompenseId', label: 'Récompense une fois atteint', type: 'reward' },
  ],
  routines: [
    { key: 'rythme', label: 'Rythme', type: 'select', options: RHYTHMS },
    { key: 'fois', label: 'Fois par semaine (1 à 7)', type: 'number' },
    { key: 'jours', label: 'Les jours', type: 'weekdays' },
    { key: 'recompenseId', label: 'Récompense de série', type: 'reward' },
    { key: 'palier', label: 'Débloquée à (d\'affilée)', type: 'number' },
  ],
};

const DEFAULTS = {
  courses: { quantite: null, rayon: null, magasin: null, coche: false, recurrent: false },
  achats: { prix: null, pourQuand: null },
  jeux: { plateforme: null, statut: 'a-jouer', dureeEstimee: null },
  experiences: { ou: null, avecQui: null, saison: null },
  voyages: { destination: null, periode: null, idees: [] },
  objectifs: { cible: null, actuel: 0, unite: null, echeance: null, etapes: [], recompenseId: null, debloque: null },
  routines: { rythme: 'quotidien', fois: null, jours: [], checkins: [], recompenseId: null, palier: null, debloque: null },
};

/** A kind's fields with its defaults filled in. */
export function fieldsOf(kind, fields = {}) {
  return { ...structuredClone(DEFAULTS[kind] || {}), ...(fields || {}) };
}

// --- the quick add ---

const QUANTITY = /^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|cl|ml|x|pots?|paquets?|boîtes?|bouteilles?)?)\s+(.+)$/i;

/**
 * What a quick add's line makes: the title, the #tags, and for a shopping list a leading quantity (« 2 kg farine »).
 * Answers null for an empty line.
 */
export function parseQuickAdd(kind, line) {
  let text = String(line || '').trim();
  const tags = [];
  text = text.replace(/(^|\s)#([\p{L}\p{N}_-]{1,40})/gu, (_, sp, t) => {
    const tag = t.toLowerCase();
    if (!tags.includes(tag)) tags.push(tag);
    return sp;
  }).replace(/\s+/g, ' ').trim();
  const out = { titre: text, tags, fields: {} };
  if (kind === 'courses') {
    const m = QUANTITY.exec(text);
    if (m) {
      out.fields.quantite = m[1].replace(/\s+/g, ' ');
      out.titre = m[2];
    }
  }
  if (!out.titre) return null;
  return out;
}

// --- the outbox's events (SPEC §3) ---

/** The event that creates a list, with the client id the page gives it. */
export function newListEvent(kind, name, newId) {
  return { type: 'list.create', list: { id: newId(), kind, name: String(name).trim() } };
}

/** The event that adds an entry to a list, with its client id. */
export function newEntryEvent(listId, entry, newId) {
  return { type: 'entry.create', listId, entry: { ...entry, id: newId() } };
}

export const updateEntryEvent = (entryId, patch) => ({ type: 'entry.update', entryId, patch });
export const deleteEntryEvent = (entryId) => ({ type: 'entry.delete', entryId });
export const updateListEvent = (listId, patch) => ({ type: 'list.update', listId, patch });
export const deleteListEvent = (listId) => ({ type: 'list.delete', listId });
export const clearListEvent = (listId) => ({ type: 'list.clear', listId });

// --- done and check ---

/** Whether an entry counts as done: a checked shopping item, or a status other than open. */
export function isDone(entry) {
  if (entry.kind === 'courses' && entry.fields && entry.fields.coche) return true;
  return entry.statut !== 'ouvert';
}

/**
 * The patch the check box makes: a shopping item is checked; a routine is checked in today (or today's check-in
 * undone); another entry is marked done (or open again).
 */
export function togglePatch(entry, today = localDay(new Date())) {
  if (entry.kind === 'courses') return { fields: { coche: !entry.fields.coche } };
  if (entry.kind === 'routines') return { progress: { checkin: today, fait: !fieldsOf('routines', entry.fields).checkins.includes(today) } };
  return { statut: entry.statut === 'ouvert' ? 'fait' : 'ouvert' };
}

/** Whether a row's box is ticked: an entry done, or a routine checked in today. */
export function rowChecked(entry, today = localDay(new Date())) {
  if (entry.kind === 'routines' && entry.statut === 'ouvert') return fieldsOf('routines', entry.fields).checkins.includes(today);
  return isDone(entry);
}

/** The entries to show: in their order, the done ones after the open ones, or hidden. */
export function visibleEntries(entries, { showDone = true } = {}) {
  const sorted = [...entries].sort((a, b) => a.position - b.position);
  const open = sorted.filter((e) => !isDone(e));
  return showDone ? [...open, ...sorted.filter(isDone)] : open;
}

/**
 * The position (an index in the list's order: the store's positions may have gaps after a delete) an entry dropped
 * on another takes: the target's place, so it lands before a target that was above it and after one that was below.
 */
export function dropTarget(entries, targetId) {
  const i = [...entries].sort((a, b) => a.position - b.position).findIndex((e) => e.id === targetId);
  return i < 0 ? null : i;
}

/**
 * The position an entry moves to, one step up (-1) or down (+1) among the entries as they are shown (`shown`, the
 * done ones last): the place of its neighbour there in the whole list (`all`); null at an end.
 */
export function moveTarget(shown, entryId, delta, all = shown) {
  const i = shown.findIndex((e) => e.id === entryId);
  const neighbour = i < 0 ? undefined : shown[i + delta];
  return neighbour ? dropTarget(all, neighbour.id) : null;
}

// --- what a row says ---

/** A number as written in French: « 5,5 ». */
export const num = (n) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n);
const euros = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(n);
const frDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A checklist's count: « 2/5 ». */
export const stepsDone = (steps) => `${(steps || []).filter((s) => s.fait).length}/${(steps || []).length}`;

/** The short line under an entry's title: its kind's fields that are set. */
export function summary(entry) {
  const f = fieldsOf(entry.kind, entry.fields);
  const bits = [];
  switch (entry.kind) {
    case 'courses':
      if (f.quantite) bits.push(f.quantite);
      if (f.rayon) bits.push(f.rayon);
      if (f.magasin) bits.push(f.magasin);
      if (f.recurrent) bits.push('récurrent');
      break;
    case 'achats':
      if (f.prix !== null) bits.push(euros(f.prix));
      if (f.pourQuand) bits.push(`pour ${f.pourQuand}`);
      break;
    case 'jeux':
      bits.push(GAME_STATUSES[f.statut] || f.statut);
      if (f.plateforme) bits.push(f.plateforme);
      if (f.dureeEstimee !== null) bits.push(`${f.dureeEstimee} h`);
      break;
    case 'experiences':
      if (f.ou) bits.push(f.ou);
      if (f.avecQui) bits.push(`avec ${f.avecQui}`);
      if (f.saison) bits.push(f.saison);
      break;
    case 'voyages':
      if (f.destination) bits.push(f.destination);
      if (f.periode) bits.push(f.periode);
      if (f.idees.length) bits.push(`idées ${stepsDone(f.idees)}`);
      break;
    case 'objectifs':
      if (f.cible !== null) bits.push(`${num(f.actuel)}/${num(f.cible)}${f.unite ? ` ${f.unite}` : ''}`);
      if (f.etapes.length) bits.push(`étapes ${stepsDone(f.etapes)}`);
      if (f.echeance) bits.push(`avant le ${frDate(f.echeance)}`);
      break;
    case 'routines':
      bits.push(rhythmLabel(f));
      break;
  }
  if (entry.duree) bits.push(`${entry.duree} min`);
  return bits.join(' · ');
}

// --- goals (SPEC §2): « +1 », « Où j'en suis », a step ticked; reached is shown, the owner closes ---

const round = (n) => Math.round(n * 1e6) / 1e6;

/**
 * A goal's or a routine's fields after a move, as the server's (src/core/model.ts applyProgress and moveFields); null
 * for what it refuses. `today` is the page's day, for a check-in.
 */
export function applyProgress(entry, p, today = localDay(new Date())) {
  if ('checkin' in p) {
    if (entry.kind !== 'routines') return null;
    const r = fieldsOf('routines', entry.fields);
    const there = r.checkins.includes(p.checkin);
    if (p.fait) {
      if (p.checkin > today || p.checkin < addDays(today, -1)) return null;
      return there ? r : { ...r, checkins: [...r.checkins, p.checkin].sort() };
    }
    if (p.checkin !== today) return null;
    return there ? { ...r, checkins: r.checkins.filter((d) => d !== p.checkin) } : r;
  }
  if (entry.kind !== 'objectifs') return null;
  const g = fieldsOf('objectifs', entry.fields);
  if ('add' in p) return { ...g, actuel: Math.max(0, round(g.actuel + p.add)) };
  if ('set' in p) return { ...g, actuel: round(p.set) };
  if (!(p.step >= 0 && p.step < g.etapes.length)) return null;
  return { ...g, etapes: g.etapes.map((s, i) => (i === p.step ? { ...s, fait: p.fait } : s)) };
}

/** Where a goal stands, as the server's goalState: its ratio (or null) and whether it is reached. */
export function goalState(fields) {
  const f = fieldsOf('objectifs', fields);
  const ticked = f.etapes.filter((s) => s.fait).length;
  const stepsDone = f.etapes.length > 0 && ticked === f.etapes.length;
  if (f.cible !== null) return { ratio: Math.min(1, f.actuel / f.cible), reached: f.actuel >= f.cible || stepsDone };
  if (f.etapes.length) return { ratio: ticked / f.etapes.length, reached: stepsDone };
  return { ratio: null, reached: false };
}

/** The events of a goal's buttons. */
export const progressEvent = (entryId, progress) => ({ type: 'entry.update', entryId, patch: { progress } });

/** « Où j'en suis » typed by hand: a number from 0 (a comma for the decimals), or null. */
export function parseAmount(text) {
  const s = String(text ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

// --- routines (SPEC §4.1): check-ins, streaks, a reward a goal or a routine unlocks (src/core/model.ts's twins) ---

/** The day `n` days after `day` (YYYY-MM-DD), in UTC. */
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 1 (Monday) to 7 (Sunday). */
export const isoWeekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
export const weekStart = (day) => addDays(day, 1 - isoWeekday(day));
/** The page's own calendar day (the device's time zone). */
export function localDay(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function slotsOf(r) {
  const checked = new Set(r.checkins);
  if (r.rythme === 'hebdo') {
    const need = r.fois ?? 1;
    const count = new Map();
    for (const d of r.checkins) count.set(weekStart(d), (count.get(weekStart(d)) ?? 0) + 1);
    return { at: weekStart, prev: (s) => addDays(s, -7), done: (s) => (count.get(s) ?? 0) >= need, open: () => true };
  }
  if (r.rythme === 'jours') {
    if (!r.jours.length) return null;
    const at = (day) => {
      let s = day;
      while (!r.jours.includes(isoWeekday(s))) s = addDays(s, -1);
      return s;
    };
    return { at, prev: (s) => at(addDays(s, -1)), done: (s) => checked.has(s), open: (today) => r.jours.includes(isoWeekday(today)) };
  }
  return { at: (d) => d, prev: (s) => addDays(s, -1), done: (s) => checked.has(s), open: () => true };
}

/** A routine's streaks as of `today`, as the server's streaks(): { current, best, unit, today, week }. */
export function streaks(fields, today) {
  const r = fieldsOf('routines', fields);
  const unit = r.rythme === 'quotidien' ? 'jour' : r.rythme === 'hebdo' ? 'semaine' : 'fois';
  const week = r.rythme === 'hebdo' ? r.checkins.filter((d) => weekStart(d) === weekStart(today)).length : null;
  const base = { unit, today: r.checkins.includes(today), week };
  const slots = slotsOf(r);
  if (!slots || !r.checkins.length) return { current: 0, best: 0, ...base };
  let s = slots.at(today);
  if (!slots.done(s) && slots.open(today)) s = slots.prev(s);
  let current = 0;
  while (slots.done(s)) {
    current++;
    s = slots.prev(s);
  }
  const lastDay = r.checkins[r.checkins.length - 1];
  const first = slots.at(r.checkins[0]);
  let best = 0;
  let run = 0;
  for (let t = slots.at(lastDay > today ? lastDay : today); t >= first; t = slots.prev(t)) {
    run = slots.done(t) ? run + 1 : 0;
    if (run > best) best = run;
  }
  return { current, best: Math.max(best, current), ...base };
}

/** Whether a goal's or a routine's reward is earned, as the server's rewardEarned(). */
export function rewardEarned(kind, fields, today) {
  if (kind === 'objectifs') return goalState(fields).reached;
  if (kind !== 'routines') return false;
  const r = fieldsOf('routines', fields);
  return r.palier !== null && streaks(r, today).current >= r.palier;
}

/** The reward's unlock day after a change, as the server's settleReward() (the server's answer decides). */
export function settleReward(kind, before, after, today) {
  if (kind !== 'objectifs' && kind !== 'routines') return after;
  const palier = (f) => (kind === 'routines' ? f.palier ?? null : null);
  let debloque = before ? before.debloque ?? null : null;
  if (!after.recompenseId || (before && ((before.recompenseId ?? null) !== after.recompenseId || palier(before) !== palier(after)))) debloque = null;
  const earned = Boolean(after.recompenseId) && rewardEarned(kind, after, today);
  if (debloque === null && earned) debloque = today;
  else if (debloque === today && !earned) debloque = null;
  return { ...after, debloque };
}

/** « chaque jour », « 3 fois par semaine », « lun, mer, ven ». */
export function rhythmLabel(fields) {
  const r = fieldsOf('routines', fields);
  if (r.rythme === 'hebdo') return `${r.fois ?? 1} fois par semaine`;
  if (r.rythme === 'jours') return r.jours.map((d) => WEEKDAYS[d]).join(', ') || 'aucun jour';
  return 'chaque jour';
}

const UNITS = { jour: ['jour', 'jours'], semaine: ['semaine', 'semaines'], fois: ['fois', 'fois'] };
/** « 1 jour », « 3 semaines », « 4 fois ». */
export const streakCount = (n, unit) => `${n} ${UNITS[unit][n > 1 ? 1 : 0]}`;

/** What the server would refuse in a routine's rhythm, said in French, or null. */
export function routineProblem(fields) {
  const r = fieldsOf('routines', fields);
  if (r.rythme === 'hebdo' && !(Number.isInteger(r.fois) && r.fois >= 1 && r.fois <= 7)) return 'Combien de fois par semaine ? De 1 à 7.';
  if (r.rythme === 'jours' && !r.jours.length) return 'Choisis au moins un jour.';
  if (r.palier !== null && !(Number.isInteger(r.palier) && r.palier >= 1 && r.palier <= 1000)) return 'La série d\'une récompense : un nombre entier, à partir de 1.';
  if (r.recompenseId && r.palier === null) return 'À combien d\'affilée la récompense se débloque-t-elle ?';
  return null;
}

/** The entries of every list, flat. */
export const allEntries = (state) => Object.values(state.entries).flat();

/**
 * The rewards still locked, from the page's state: each goal or routine (open or not) holding a reward not unlocked
 * yet, with the reward's entry (null when it was deleted). As the server's Store.lockedRewards.
 */
export function lockedRewards(state) {
  const all = allEntries(state);
  return all
    .filter((h) => (h.kind === 'objectifs' || h.kind === 'routines') && h.fields && h.fields.recompenseId && !h.fields.debloque)
    .map((h) => ({ holder: h, reward: all.find((e) => e.id === h.fields.recompenseId) || null }));
}

/** The condition a reward waits on, said in French. */
export function rewardCondition(holder, today) {
  if (holder.kind === 'routines') {
    const r = fieldsOf('routines', holder.fields);
    const s = streaks(r, today);
    return `à ${streakCount(r.palier ?? 0, s.unit)} d'affilée de « ${holder.titre} » (série : ${streakCount(s.current, s.unit)})`;
  }
  const f = fieldsOf('objectifs', holder.fields);
  const { ratio } = goalState(f);
  return `quand « ${holder.titre} » sera atteint${ratio !== null ? ` (${Math.round(ratio * 100)} %)` : ''}`;
}

/** The entries a goal or a routine can name as its reward: those marked « récompense possible », but itself. */
export function rewardChoices(state, selfId) {
  return allEntries(state).filter((e) => e.recompense && e.id !== selfId && e.statut === 'ouvert');
}

// --- the agenda (SPEC §4.1): what comes, when, under what condition, for which reward and why ---

/** The agenda's kinds of lines, each hidable by a filter. */
export const AGENDA_KINDS = {
  echeance: 'Échéances',
  etape: 'Étapes',
  routine: 'Routines',
  recompense: 'Récompenses à débloquer',
  externe: 'Sorties à venir',
};

/** The agenda's sections, in order: what is late first. */
export const AGENDA_SECTIONS = [
  ['retard', 'En retard'],
  ['aujourdhui', 'Aujourd\'hui'],
  ['semaine', 'Cette semaine'],
  ['mois', 'Ce mois-ci'],
  ['plus-tard', 'Plus tard'],
];

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const DAYS_SHORT = { 1: 'lun.', 2: 'mar.', 3: 'mer.', 4: 'jeu.', 5: 'ven.', 6: 'sam.', 7: 'dim.' };

/**
 * « aujourd'hui », « demain », « en retard de 3 j », « mer. 16 déc. » (the year when it is not today's), « sans date »;
 * with the hour when given.
 * @param {string | null} date
 * @param {string} today
 * @param {string | null} [heure]
 */
export function whenLabel(date, today, heure = null) {
  if (!date) return 'sans date';
  const d = daysLeft(date, today);
  const at = heure ? ` à ${heure.replace(':', ' h ')}` : '';
  if (d < 0) return `en retard de ${-d} j`;
  if (d === 0) return `aujourd'hui${at}`;
  if (d === 1) return `demain${at}`;
  const [y, m, day] = date.split('-').map(Number);
  return `${DAYS_SHORT[isoWeekday(date)]} ${day} ${MONTHS[m - 1]}${y !== Number(today.slice(0, 4)) ? ` ${y}` : ''}${at}`;
}

/** The last day of a day's month. */
export function monthEnd(day) {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * The day a routine's streak reward unlocks at the earliest, every slot kept from today on (today's if not done yet),
 * or null (no palier, or beyond about four years).
 */
export function unlockDate(fields, today) {
  const r = fieldsOf('routines', fields);
  if (r.palier === null) return null;
  const sim = { ...r, checkins: [...r.checkins] };
  if (streaks(sim, today).current >= r.palier) return today;
  for (let i = 0; i < 1500; i++) {
    const d = addDays(today, i);
    if (sim.checkins.includes(d)) continue;
    const slot = r.rythme === 'jours' ? r.jours.includes(isoWeekday(d)) : r.rythme === 'hebdo' ? sim.checkins.filter((x) => weekStart(x) === weekStart(d)).length < (r.fois ?? 1) : true;
    if (!slot) continue;
    sim.checkins = [...sim.checkins, d].sort();
    if (streaks(sim, d).current >= r.palier) return d;
  }
  return null;
}

/** A routine's next slot to keep, from today: { date, condition }. */
export function nextSlot(fields, today) {
  const r = fieldsOf('routines', fields);
  if (r.rythme === 'hebdo') {
    const s = streaks(r, today);
    const need = r.fois ?? 1;
    const sunday = addDays(weekStart(today), 6);
    if (s.week < need) return { date: sunday, condition: `encore ${need - s.week} fois d'ici dimanche (${s.week}/${need} cette semaine)` };
    return { date: addDays(sunday, 7), condition: `${need} fois la semaine prochaine (celle-ci est faite)` };
  }
  for (let i = 0; i < 8; i++) {
    const d = addDays(today, i);
    if ((r.rythme === 'quotidien' || r.jours.includes(isoWeekday(d))) && !r.checkins.includes(d)) return { date: d, condition: rhythmLabel(r) };
  }
  return { date: null, condition: rhythmLabel(r) };
}

/** A goal's progress, said briefly: « 5/12 livres », « étapes 1/3 », « atteint ». */
function goalProgress(f) {
  const { reached } = goalState(f);
  if (reached) return 'atteint : à clore';
  if (f.cible !== null) return `${num(f.actuel)}/${num(f.cible)}${f.unite ? ` ${f.unite}` : ''}`;
  if (f.etapes.length) return `étapes ${stepsDone(f.etapes)}`;
  return 'sans mesure';
}

/**
 * The agenda's lines from the page's state, the day and the external events (GET /api/agenda/externes' sources):
 * each { key, kind, date, quand, titre, condition, recompense, late, listId, entryId, lien, source }. Goals'
 * deadlines and dated steps of the open goals; each open routine's next slot; the rewards still locked by an open
 * goal (at its deadline) or routine (at its earliest unlock); the external events from today on. A past line is
 * kept only when it is late (a goal not reached, a step not done).
 */
export function agenda(state, today, externes = []) {
  const all = allEntries(state);
  const byId = new Map(all.map((e) => [e.id, e]));
  const lines = [];
  const add = (line) => {
    if (line.date && line.date < today && !line.late) return;
    lines.push({ condition: null, recompense: null, late: false, listId: null, entryId: null, lien: null, source: null, ...line, quand: line.quand ?? whenLabel(line.date, today) });
  };
  const rewardOf = (f, waits) => {
    const reward = f.recompenseId ? byId.get(f.recompenseId) : null;
    if (!reward) return null;
    return f.debloque ? `« ${reward.titre} » débloquée` : `« ${reward.titre} » ${waits}`;
  };
  for (const e of all) {
    if (e.statut !== 'ouvert') continue;
    if (e.kind === 'objectifs') {
      const f = fieldsOf('objectifs', e.fields);
      const { reached } = goalState(f);
      if (f.echeance) {
        add({ key: `echeance:${e.id}`, kind: 'echeance', date: f.echeance, titre: e.titre, condition: `échéance · ${goalProgress(f)}`, recompense: rewardOf(f, 'une fois atteint'), late: f.echeance < today && !reached, listId: e.listId, entryId: e.id });
      }
      f.etapes.forEach((s, i) => {
        if (!s.date || s.fait) return;
        add({ key: `etape:${e.id}:${i}`, kind: 'etape', date: s.date, titre: s.texte, condition: `étape de « ${e.titre} »`, recompense: rewardOf(f, 'au bout de l\'objectif'), late: s.date < today, listId: e.listId, entryId: e.id });
      });
    } else if (e.kind === 'routines') {
      const f = fieldsOf('routines', e.fields);
      const s = streaks(f, today);
      const slot = nextSlot(f, today);
      const left = f.palier !== null ? Math.max(0, f.palier - s.current) : 0;
      add({
        key: `routine:${e.id}`,
        kind: 'routine',
        date: slot.date,
        titre: e.titre,
        condition: `${slot.condition} · série : ${streakCount(s.current, s.unit)} (record ${streakCount(s.best, s.unit)})`,
        recompense: rewardOf(f, `à ${streakCount(f.palier ?? 0, s.unit)} d'affilée${left ? `, encore ${streakCount(left, s.unit)}` : ''}`),
        listId: e.listId,
        entryId: e.id,
      });
    }
  }
  for (const { holder, reward } of lockedRewards(state)) {
    if (!reward || holder.statut !== 'ouvert') continue;
    const routine = holder.kind === 'routines';
    const date = routine ? unlockDate(holder.fields, today) : fieldsOf('objectifs', holder.fields).echeance;
    add({
      key: `recompense:${holder.id}`,
      kind: 'recompense',
      date,
      quand: routine && date ? `au plus tôt ${whenLabel(date, today)}` : date ? `avant ${whenLabel(date, today)}` : 'sans date',
      titre: reward.titre,
      condition: rewardCondition(holder, today),
      recompense: routine ? `pour la série de « ${holder.titre} »` : `pour l'objectif « ${holder.titre} »`,
      // a goal's reward waits on the goal: late with it
      late: !routine && Boolean(date) && date < today,
      listId: holder.listId,
      entryId: holder.id,
    });
  }
  for (const src of externes) {
    for (const it of src.items || []) {
      if (!it.date || it.date < today) continue;
      const label = src.app.charAt(0).toUpperCase() + src.app.slice(1);
      add({ key: `externe:${src.app}:${it.id}`, kind: 'externe', date: it.date, quand: whenLabel(it.date, today, it.heure), titre: it.titre, condition: [it.genre, it.detail].filter(Boolean).join(' · ') || null, lien: it.lien, source: label });
    }
  }
  return lines;
}

const KIND_ORDER = Object.keys(AGENDA_KINDS);

/** The lines in their sections (late, today, this week, this month, later; the undated last), hidden kinds left out. */
export function agendaSections(lines, today, hidden = []) {
  const weekEnd = addDays(weekStart(today), 6);
  const end = monthEnd(today);
  const sectionOf = (l) => {
    if (l.late) return 'retard';
    if (!l.date) return 'plus-tard';
    if (l.date <= today) return 'aujourdhui';
    if (l.date <= weekEnd) return 'semaine';
    if (l.date <= end) return 'mois';
    return 'plus-tard';
  };
  const shown = lines
    .filter((l) => !hidden.includes(l.kind))
    .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.titre.localeCompare(b.titre));
  return AGENDA_SECTIONS.map(([id, label]) => ({ id, label, lines: shown.filter((l) => sectionOf(l) === id) })).filter((s) => s.lines.length);
}

/** The kinds hidden on this device, as kept (an array of AGENDA_KINDS' keys; anything else dropped). */
export function readHidden(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((k) => k in AGENDA_KINDS) : [];
  } catch {
    return [];
  }
}

// --- the year's setting (SPEC §4.1): « Mon année <year> », last year's review, the resolutions, the routines ---

/** The year the flow is offered for, from 20 December (the next year) to 31 January (this one); else null. */
export function yearOffer(today) {
  const [y, m, d] = today.split('-').map(Number);
  if (m === 12 && d >= 20) return y + 1;
  if (m === 1) return y;
  return null;
}

/** The year the flow opens on when used out of its window: the next year from July, else this one. */
export function yearDefault(today) {
  const offered = yearOffer(today);
  if (offered) return offered;
  const [y, m] = today.split('-').map(Number);
  return m >= 7 ? y + 1 : y;
}

/** The name of the year's goals list. */
export const yearListName = (year) => `Objectifs ${year}`;

/** Where a goal stands for the review: « atteint » (closed done, or reached), « abandonne », else « en-cours ». */
export function reviewState(entry) {
  if (entry.statut === 'fait') return 'atteint';
  if (entry.statut === 'abandonne') return 'abandonne';
  return goalState(fieldsOf('objectifs', entry.fields)).reached ? 'atteint' : 'en-cours';
}

export const REVIEW_STATES = { atteint: 'Atteint', 'en-cours': 'En cours', abandonne: 'Abandonné' };

/**
 * Last year's goals to review before setting `year`: the goals outside the year's own list whose deadline falls
 * before the year (or, undated, made before it), still open or touched since the start of the year before.
 */
export function yearReview(state, year) {
  const start = `${year}-01-01`;
  const lastStart = `${year - 1}-01-01`;
  const own = new Set(state.lists.filter((l) => l.kind === 'objectifs' && l.name === yearListName(year)).map((l) => l.id));
  return allEntries(state).filter((e) => {
    if (e.kind !== 'objectifs' || own.has(e.listId)) return false;
    const f = fieldsOf('objectifs', e.fields);
    const before = f.echeance ? f.echeance < start : (e.createdAt || '') < start;
    return before && (e.statut === 'ouvert' || (e.updatedAt || '') >= lastStart);
  });
}

/** A new draft for `year`: each goal of the review with its state (a reached goal proposed done) and whether it carries over. */
export function newYearDraft(state, year) {
  const review = {};
  for (const e of yearReview(state, year)) {
    const s = reviewState(e);
    review[e.id] = { etat: s, reporter: s === 'en-cours' };
  }
  return { year, step: 1, review, resolutions: [], routines: [], stop: [] };
}

/** A goal carried over into `year`: the same aim from zero, the steps not done, its deadline at the year's end. */
export function carryOver(entry, year) {
  const f = fieldsOf('objectifs', entry.fields);
  const etapes = f.etapes.filter((s) => !s.fait).map((s) => ({ texte: s.texte, fait: false }));
  return {
    titre: entry.titre,
    note: entry.note ?? null,
    tags: [...new Set([...(entry.tags || []), String(year)])],
    priorite: entry.priorite || 'normale',
    fields: {
      cible: f.cible,
      actuel: 0,
      unite: f.unite,
      echeance: `${year}-12-31`,
      etapes,
      // an unlocked reward was earned last year; one still locked carries over with its goal
      recompenseId: f.debloque ? null : f.recompenseId,
    },
  };
}

/** What the flow cannot apply, said in French, or null: a resolution's title and target, a routine's rhythm. */
export function draftProblem(draft) {
  for (const r of draft.resolutions) {
    if (!String(r.titre || '').trim()) return 'Une résolution sans titre.';
    if (r.cible !== null && r.cible !== undefined && !(r.cible > 0)) return `« ${r.titre} » : la cible doit être au-dessus de 0.`;
  }
  for (const r of draft.routines) {
    if (!String(r.titre || '').trim()) return 'Une routine sans titre.';
    const problem = routineProblem(r);
    if (problem) return `« ${r.titre} » : ${problem}`;
  }
  return null;
}

/**
 * The outbox's events that apply a draft: the year's goals list (made when missing), a routines list when one is
 * needed, last year's goals closed as reviewed, the goals carried over, the resolutions, the routines, and the
 * routines stopped. All of it then shows in the agenda (deadlines, dated steps, routines, rewards).
 */
export function yearEvents(state, draft, newId) {
  const events = [];
  const year = draft.year;
  let goalsList = state.lists.find((l) => l.kind === 'objectifs' && l.name === yearListName(year));
  let goalsId = goalsList?.id;
  const needGoals = draft.resolutions.length > 0 || Object.values(draft.review).some((r) => r.reporter);
  if (!goalsId && needGoals) {
    const ev = newListEvent('objectifs', yearListName(year), newId);
    goalsId = ev.list.id;
    events.push(ev);
  }
  let routinesId = state.lists.filter((l) => l.kind === 'routines').sort((a, b) => a.position - b.position)[0]?.id;
  if (!routinesId && draft.routines.length) {
    const ev = newListEvent('routines', 'Routines', newId);
    routinesId = ev.list.id;
    events.push(ev);
  }
  const byId = new Map(allEntries(state).map((e) => [e.id, e]));
  const STATUT = { atteint: 'fait', abandonne: 'abandonne', 'en-cours': 'ouvert' };
  for (const [id, r] of Object.entries(draft.review)) {
    const e = byId.get(id);
    if (!e) continue;
    const statut = STATUT[r.etat];
    if (statut && statut !== e.statut) events.push(updateEntryEvent(id, { statut }));
    if (!r.reporter) continue;
    const carried = carryOver(e, year);
    if (carried.fields.recompenseId && !byId.has(carried.fields.recompenseId)) carried.fields.recompenseId = null;
    events.push(newEntryEvent(goalsId, carried, newId));
  }
  for (const r of draft.resolutions) {
    const etapes = (r.etapes || []).filter((s) => String(s.texte || '').trim()).map((s) => ({ texte: s.texte.trim(), fait: false, ...(s.date && { date: s.date }) }));
    events.push(newEntryEvent(goalsId, {
      titre: r.titre.trim(),
      tags: [String(year)],
      fields: { cible: r.cible ?? null, unite: r.unite || null, echeance: r.echeance || `${year}-12-31`, etapes, recompenseId: r.recompenseId || null },
    }, newId));
  }
  for (const r of draft.routines) {
    const rythme = r.rythme || 'quotidien';
    events.push(newEntryEvent(routinesId, {
      titre: r.titre.trim(),
      tags: [String(year)],
      fields: {
        rythme,
        fois: rythme === 'hebdo' ? r.fois : null,
        jours: rythme === 'jours' ? r.jours : [],
        recompenseId: r.recompenseId || null,
        palier: r.recompenseId ? r.palier : null,
      },
    }, newId));
  }
  for (const id of draft.stop) if (byId.get(id)?.statut === 'ouvert') events.push(updateEntryEvent(id, { statut: 'fait' }));
  return events;
}

/** The draft kept on the device between two visits, or null when it is not one. */
export function readDraft(json, year) {
  try {
    const d = JSON.parse(json);
    if (!d || d.year !== year || typeof d.review !== 'object' || !Array.isArray(d.resolutions) || !Array.isArray(d.routines) || !Array.isArray(d.stop)) return null;
    return { step: 1, ...d };
  } catch {
    return null;
  }
}

/** Days left before a goal's deadline (negative once passed), from today's date (YYYY-MM-DD). */
export function daysLeft(echeance, today) {
  if (!echeance) return null;
  return Math.round((Date.parse(`${echeance}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

// --- the page's own state, changed by an event before the server has it ---

/**
 * The state after an event: { lists: [...], entries: { [listId]: [...] } }, new objects (the old state untouched).
 * `now` stamps what changed. What the server would refuse is left as it was: the server's answer decides.
 */
export function applyLocal(state, event, now = new Date().toISOString()) {
  const lists = state.lists.map((l) => ({ ...l }));
  const entries = Object.fromEntries(Object.entries(state.entries).map(([k, v]) => [k, v.map((e) => ({ ...e }))]));
  const findEntry = (id) => {
    for (const [listId, list] of Object.entries(entries)) {
      const i = list.findIndex((e) => e.id === id);
      if (i >= 0) return { listId, list, i };
    }
    return null;
  };
  const renumber = (arr) => arr.forEach((x, i) => { x.position = i; });
  switch (event.type) {
    case 'list.create': {
      const l = event.list;
      if (!lists.some((x) => x.id === l.id)) {
        lists.push({ id: l.id, kind: l.kind, name: l.name, position: lists.length, createdAt: now, updatedAt: now, open: 0, total: 0 });
        entries[l.id] = [];
      }
      break;
    }
    case 'list.update': {
      const l = lists.find((x) => x.id === event.listId);
      if (!l) break;
      if (event.patch.name !== undefined) l.name = event.patch.name;
      if (event.patch.position !== undefined) {
        const rest = lists.filter((x) => x.id !== l.id).sort((a, b) => a.position - b.position);
        rest.splice(Math.min(event.patch.position, rest.length), 0, l);
        renumber(rest);
        lists.sort((a, b) => a.position - b.position);
      }
      l.updatedAt = now;
      break;
    }
    case 'list.delete': {
      const i = lists.findIndex((x) => x.id === event.listId);
      if (i >= 0) lists.splice(i, 1);
      delete entries[event.listId];
      break;
    }
    case 'list.clear': {
      const list = entries[event.listId];
      if (!list) break;
      entries[event.listId] = list
        .filter((e) => !(e.fields.coche && !e.fields.recurrent))
        .map((e) => (e.fields.coche ? { ...e, statut: 'ouvert', fields: { ...e.fields, coche: false }, updatedAt: now } : e));
      break;
    }
    case 'entry.create': {
      const list = lists.find((x) => x.id === event.listId);
      if (!list) break;
      const arr = entries[event.listId] || (entries[event.listId] = []);
      const e = event.entry;
      if (arr.some((x) => x.id === e.id)) break;
      arr.push({
        id: e.id,
        listId: event.listId,
        kind: list.kind,
        titre: e.titre,
        note: e.note ?? null,
        lien: e.lien ?? null,
        tags: e.tags || [],
        priorite: e.priorite || 'normale',
        statut: e.statut || 'ouvert',
        recompense: Boolean(e.recompense),
        duree: e.duree ?? null,
        position: arr.reduce((m, x) => Math.max(m, x.position + 1), 0),
        fields: settleReward(list.kind, null, fieldsOf(list.kind, e.fields), localDay(new Date(now))),
        createdAt: now,
        updatedAt: now,
      });
      break;
    }
    case 'entry.update': {
      const hit = findEntry(event.entryId);
      if (!hit) break;
      const { list, i } = hit;
      const { fields, position, progress, ...common } = event.patch;
      const today = localDay(new Date(now));
      const e = { ...list[i], ...common, updatedAt: now };
      if (fields) e.fields = { ...e.fields, ...fields };
      if (progress) {
        const moved = applyProgress(e, progress, today);
        if (!moved) break;
        e.fields = moved;
      }
      if (fields || progress) e.fields = settleReward(e.kind, list[i].fields, fieldsOf(e.kind, e.fields), today);
      list[i] = e;
      if (position !== undefined) {
        const rest = list.filter((x) => x.id !== e.id).sort((a, b) => a.position - b.position);
        rest.splice(Math.min(position, rest.length), 0, e);
        renumber(rest);
      }
      break;
    }
    case 'entry.delete': {
      const hit = findEntry(event.entryId);
      if (hit) hit.list.splice(hit.i, 1);
      break;
    }
  }
  for (const l of lists) {
    if (entries[l.id]) {
      l.total = entries[l.id].length;
      l.open = entries[l.id].filter((e) => !isDone(e)).length;
    }
  }
  return { ...state, lists, entries };
}

/** The lists grouped by kind, in the kinds' order, each group in the lists' order. */
export function groupLists(lists) {
  return KIND_IDS.map((kind) => ({ kind, label: KINDS[kind].label, lists: lists.filter((l) => l.kind === kind).sort((a, b) => a.position - b.position) })).filter((g) => g.lists.length);
}

/** The words the sync badge shows: online and nothing waiting, or what waits. */
export function syncLabel({ online, pending }) {
  if (pending > 0) return `${online ? 'Envoi' : 'Hors ligne'} · ${pending} en attente`;
  return online ? 'À jour' : 'Hors ligne';
}

/**
 * The children a node is given, flattened, without what a condition left (null, undefined, false): `cond && h(...)`
 * then adds nothing, where replaceChildren would write it as the text « undefined » or « false ».
 */
export function present(children) {
  return children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
}
