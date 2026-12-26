import { bloodCombatContext, spendBlood } from './blood-ledger.mjs';
import { canonicalName } from './ru/naming.mjs';
import { NS, serialize, syncCondition } from './transactions.mjs';
import { flag, requireGM, integer } from './advancement.mjs';
import { effectiveStrength, potenceAutoSuccesses } from './discipline-effects.mjs';
import { trackSize } from './health-track.mjs';

export const durations = [
  '1000 лет и более',
  '500 лет',
  '100 лет',
  '50 лет',
  '10 лет',
  '1 год',
  '1 месяц',
  '2 недели',
  '1 неделя',
  '3 дня',
  '1 день',
];
export function datePlus(iso, months = 0, days = 0) {
  const d = new Date(iso + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== iso)
    throw Error('Проверь дату ночи.');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const end = new Date(d);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  d.setUTCDate(Math.min(day, end.getUTCDate()) + days);
  return d.toISOString().split('T')[0];
}
export function readyDate(iso, h) {
  integer(h, 0, 10);
  return h < 7
    ? datePlus(iso, [12000, 6000, 1200, 600, 120, 12, 1][h])
    : datePlus(iso, 0, [14, 7, 3, 1][h - 7]);
}
// No private records in actor flags, chat or player world settings.
export function vault() {
  requireGM();
  const doc = game.journal.find((j) => j.getFlag(NS, 'isKeeperBook'));
  if (doc && Object.entries(doc.ownership || {}).some(([id, l]) => l > 0 && !game.users.get(id)?.isGM))
    throw Error('Закрой доступ игроков к журналу «Тайны хроники».');
  return doc;
}
export function book() {
  return JSON.parse(vault()?.getFlag(NS, 'keeperData') || '{"bonds":[],"rites":[],"souls":{},"night":""}');
}
const bookKey = {};
async function saveBook(db) {
  requireGM();
  const payload = JSON.stringify(db);
  const journal = vault();
  if (journal) await journal.setFlag(NS, 'keeperData', payload);
  else
    await JournalEntry.create({
      name: 'Blood Onyx · Тайны хроники',
      ownership: { default: 0 },
      flags: { [NS]: { isKeeperBook: true, keeperData: payload } },
    });
  if (vault()?.getFlag(NS, 'keeperData') !== payload) throw Error('Журнал не сохранился. Обнови панель.');
}
export function writeBook(change) {
  requireGM();
  return serialize(bookKey, async () => {
    const db = book();
    if (db.closing) throw Error('Сначала продолжи завершение ночи.');
    await change(db);
    await saveBook(db);
  });
}
function nextCheck(night, actor) {
  return datePlus(night, Math.max(1, 12 - integer(actor.system.willpower.max, 0, 10)));
}

export function markContact(b, actor, night) {
  if (!b || b.type !== 'bond' || !b.n || actor?.uuid !== b.from || night < b.date)
    throw Error('Проверь дату и участников Уз.');
  b.next = nextCheck(night, actor);
  b.date = b.contact = night;
}

function leadingGM() {
  requireGM();
  if (game.users.activeGM?.id !== game.user.id) throw Error('Завершить ночь может активный Рассказчик.');
}
function players() {
  const assigned = new Set(
    Array.from(game.users)
      .filter((u) => !u.isGM)
      .map((u) => u.character?.uuid)
  );
  return new Map(
    Array.from(game.actors)
      .filter((a) => a.type === 'vampire' && !a.isToken && (a.hasPlayerOwner || assigned.has(a.uuid)))
      .map((a) => [a.uuid, a])
  );
}
const PAID = 'Уже оплачено';
function skipReason(a, next) {
  if (!a) return 'Лист больше не принадлежит игроку';
  if (flag(a, 'lastDawn') >= next) return PAID;
  if (flag(a, 'torpor')?.active) return 'Торпор';
  if (a.statuses?.has('dead') || a.statuses?.has('vtm-dead')) return 'Мёртв';
  if (!(a.system.blood?.value >= 1)) return 'Нет крови · решение Рассказчика';
  return '';
}
export function nightPlan(db, night, actors) {
  leadingGM();
  const next = datePlus(night, 0, 1);
  if (next.length !== 10 || (db.night && db.night !== night))
    throw Error('Проверь игровую дату и обнови панель.');
  if (db.closedThrough >= night) throw Error('Эта ночь уже завершена. Выбери более позднюю дату.');
  const roster = players();
  const costs = (db.closing?.roster || Array.from(roster, ([id, a]) => ({ id, name: a.name }))).map(
    ({ id, name }) => {
      const a = roster.get(id);
      return { id, name: a?.name || name, blood: a?.system.blood?.value, skip: skipReason(a, next) };
    }
  );
  const all = new Map(actors.map((a) => [a.uuid, a]));
  const ties = [];
  db.bonds.forEach((b, index) => {
    if (b.type !== 'bond' || !b.n || !b.next || b.next > next) return;
    const from = all.get(b.from),
      to = all.get(b.to);
    const change = {
      index,
      vassal: b.from,
      regent: b.to,
      from: from?.name || b.from,
      to: to?.name || b.to,
      before: b.n,
      after: b.n,
      date: b.date,
      next: b.next,
    };
    if (!from) change.skip = 'Нет листа вассала';
    else
      while (change.after > 0 && change.next <= next) {
        change.date = change.next;
        change.after--;
        change.next = change.after ? nextCheck(change.date, from) : null;
      }
    ties.push(change);
  });
  return { night, next, costs, ties };
}

// The receipt lives on the same document as the debit. It outlives combat rounds,
// reconnects and pruning of short-lived action receipts.
async function payDawn(a, next, expected) {
  return serialize(a, async () => {
    leadingGM();
    const skip = skipReason(a, next);
    if (skip === PAID) return;
    if (skip || a.system.blood.value !== expected) throw Error('Лист изменился.');
    if (bloodCombatContext(a, game)) throw Error('Сначала заверши бой или сними отметку.');
    await a.update(
      { 'system.blood.value': expected - 1, ['flags.' + NS + '.lastDawn']: next },
      { vtmBloodTransaction: 'dawn:' + next }
    );
    if (flag(a, 'lastDawn') !== next) throw Error('Лист не сохранился.');
  });
}

export function endNight(plan, selected, actors) {
  leadingGM();
  return serialize(bookKey, async () => {
    const db = book();
    const current = nightPlan(db, plan.night, actors());
    if (JSON.stringify(current) !== JSON.stringify(plan)) throw Error('Данные изменились. Обнови расчёт.');
    const { night, next, costs, ties } = current;
    const targets = costs.filter((c) => !c.skip && selected.has(c.id));
    const fighting = targets.filter((c) => bloodCombatContext({ uuid: c.id }, game));
    if (fighting.length)
      throw Error(fighting.map((c) => c.name).join(', ') + ' · Сначала заверши бой или сними отметку.');
    if (targets.length) {
      db.night = night;
      db.closing = {
        roster: costs
          .filter((c) => c.skip === PAID || (!c.skip && selected.has(c.id)))
          .map(({ id, name }) => ({ id, name })),
      };
      leadingGM();
      await saveBook(db);
      const roster = players();
      const results = await Promise.allSettled(
        targets.map(async (c) => {
          const a = roster.get(c.id);
          if (!a) throw Error('Проверь владельца листа.');
          await payDawn(a, next, c.blood);
        })
      );
      const errors = results.flatMap((r, i) =>
        r.status === 'rejected' ? [targets[i].name + ' · ' + r.reason.message] : []
      );
      if (errors.length)
        throw Error(errors.join(' / ') + ' Обнови расчёт и продолжи. Оплаченные листы будут пропущены.');
    }
    leadingGM();
    for (const t of ties)
      if (!t.skip) Object.assign(db.bonds[t.index], { n: t.after, date: t.date, next: t.next });
    db.night = next;
    db.closedThrough = night;
    delete db.closing;
    await saveBook(db);
    return (
      'Наступила ночь ' +
      next +
      ' · Оплатили пробуждение — ' +
      (targets.length + costs.filter((c) => c.skip === PAID).length) +
      ' · Ослабли Узы — ' +
      ties.filter((t) => !t.skip).length
    );
  });
}
export function nextTie(old, die) {
  integer(die, 1, 10);
  return old === 0 ? die : die === 1 ? Math.max(1, old - 1) : die > old ? old + 1 : old;
}
export function bond(db, from, to, night, kind = 'drink', roll) {
  if (!from || !to || from.uuid === to.uuid) throw Error('Укажи двух разных участников.');
  const type = kind === 'rite' ? 'vinculum' : 'bond';
  const prev = db.bonds.find((b) => b.from === from.uuid && b.to === to.uuid && b.type === type);
  if (prev && prev.date > night) throw Error('Эта дата раньше последней записи.');
  if (prev?.date === night && kind === 'drink' && prev.dates?.includes(night))
    throw Error('Эта ночь уже учтена.');
  const n = prev?.n || 0;
  if (
    kind === 'drink' &&
    db.bonds.some((b) => b.from === from.uuid && b.to !== to.uuid && b.type === 'bond' && b.n === 3)
  )
    throw Error('У вассала уже есть полные Узы.');
  let value =
    kind === 'rite'
      ? nextTie(n, roll)
      : kind === 'reduce'
      ? Math.max(0, n - 1)
      : Math.min(3, n + (!n && canonicalName(from.system.clan) === 'Tremere' ? 2 : 1));
  if (!prev && !value) throw Error('Нет действующих Уз.');
  const b = prev || { type, from: from.uuid, to: to.uuid, dates: [] };
  b.date = night;
  b.n = value;
  if (kind !== 'reduce') b.dates.push(night);
  b.next = type === 'bond' && value ? nextCheck(night, from) : null;
  if (!prev) db.bonds.push(b);
  return value;
}
export async function rite(db, members, night) {
  if (members.length < 2) throw Error('Укажи хотя бы двух участников.');
  const rolls = [];
  for (const a of members)
    for (const b of members)
      if (a !== b) {
        const roll = await new Roll('1d10').evaluate();
        const n = bond(db, a, b, night, 'rite', roll.total);
        rolls.push({ from: a.uuid, to: b.uuid, die: roll.total, n });
      }
  db.rites = [...db.rites, { night, rolls }].slice(-30);
}
export async function privateRoll(pool, diff, bonus = 0) {
  requireGM();
  const r = await new Roll(integer(pool, 1, 100) + 'd10').evaluate();
  const dice = r.dice[0].results.map((x) => x.result);
  const hits = dice.filter((n) => n >= integer(diff, 2, 10)).length + bonus;
  const ones = dice.filter((n) => n === 1).length;
  return { dice, total: Math.max(0, hits - ones), botch: !hits && ones > 0, diff };
}
export function torpor(a, active, night, until, cause) {
  requireGM();
  return serialize(a, async () => {
    if (active && datePlus(until) < datePlus(night)) throw Error('Пробуждение раньше начала торпора.');
    await a.setFlag(NS, 'torpor', active ? { active, night, until, cause } : { active: false, ended: night });
    await syncCondition(a);
  });
}
export async function tryWake(a, night) {
  requireGM();
  const t = flag(a, 'torpor');
  if (!t?.active || night < t.until)
    throw Error('Срок ещё не наступил. При исключении используй ручное пробуждение.');
  if (t.attempt === night) throw Error('В эту ночь уже была попытка.');
  if (!a.system.humanity) throw Error('Нулевой рейтинг. Требуется решение Рассказчика.');
  if (
    !(await spendBlood(a, 1, {
      reason: 'Пробуждение',
      requestId: 'wake:' + a.id + ':' + t.night + ':' + night,
    }))
  )
    throw Error('Для пробуждения нужен пункт крови.');
  const result = await privateRoll(a.system.humanity, 8);
  await a.setFlag(NS, 'torpor', { ...t, attempt: night, result });
  return result;
}
export function startSoul(db, a, t) {
  if (!t || a.type !== 'vampire' || t.type !== 'vampire' || a.uuid === t.uuid)
    throw Error('Нужны два разных вампира.');
  if (t.system.blood.value > 0) throw Error('У жертвы ещё есть кровь. Сверь лист.');
  if (db.souls[a.uuid]?.running) throw Error('Сначала заверши предыдущую попытку.');
  db.souls[a.uuid] = {
    running: true,
    target: t.uuid,
    generation: t.system.generation,
    need: trackSize(t.system),
    score: 0,
    rounds: [],
  };
}
export async function soulRoll(db, a) {
  const s = db.souls[a.uuid];
  if (!s?.running || s.score >= s.need || s.failed) throw Error('Проверки закончены.');
  const roll = await privateRoll(effectiveStrength(a), 9, potenceAutoSuccesses(a));
  s.rounds.push(roll);
  s.score += roll.total;
  if (!roll.total) s.failed = true;
}
export async function finishSoul(db, a, night, generation, morality, until) {
  requireGM();
  const s = db.souls[a.uuid];
  if (!s?.running || s.score < s.need || s.failed) throw Error('Нет завершённой проверки.');
  integer(generation, 3, a.system.generation);
  integer(morality, 0, 10);
  if (generation < Math.min(s.generation, a.system.generation)) throw Error('Проверь поколение жертвы.');
  if (datePlus(until) < night) throw Error('Проверь срок следа в ауре.');
  const current = await globalThis.fromUuid(s.target);
  if (!current || current.system.blood.value > 0 || current.system.generation !== s.generation)
    throw Error('Проверь текущее состояние жертвы.');
  const old = a.system.generation;
  s.previous = { generation: old, humanity: a.system.humanity };
  await a.update({
    'system.generation': generation,
    'system.humanity': morality,
    'flags.vtm-v20.virtueManualHumanity': true,
  });
  Object.assign(s, { running: false, night, until, generationAfter: generation, morality });
  db.history = [...(db.history || []), { ...s, actor: a.uuid }];
}
