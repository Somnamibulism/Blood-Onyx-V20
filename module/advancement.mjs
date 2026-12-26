import { VTM } from './config.mjs';
import { canonicalName, displayName, russianDocument } from './ru/naming.mjs';
import { clanDisciplinesFor, hasZeroAppearance } from './clan-weaknesses.mjs';
import { DISCIPLINES } from './compendiums.mjs';
import { NS, serialize } from './transactions.mjs';

export const flag = (a, key) => a.getFlag(NS, key);
export function requireGM() {
  if (!game.user.isGM) throw Error('Это действие подтверждает Рассказчик.');
}
export function integer(n, lo, hi) {
  if (n == null || String(n).trim() === '' || !Number.isInteger(+n) || +n < lo || +n > hi)
    throw Error('Укажи целое число от ' + lo + ' до ' + hi + '.');
  return +n;
}
export function pathName(actor) {
  const path = actor.system.pathName?.trim();
  return !path || path === 'Humanity' ? 'Человечность' : path;
}
const fields = { attributes: 'Характеристики', abilities: 'Способности', virtues: 'Добродетели' };
export function optionsFor(a) {
  const s = a.system,
    rows = [],
    clan = canonicalName(s.clan),
    max = s.traitMax || VTM.generationTable[s.generation]?.traitMax || 5;
  function add(id, group, label, n, limit, cost, meta = {}) {
    if (n >= limit) return;
    rows.push({ id, group, label, n, limit, cost: Math.max(1, cost), ...meta });
  }
  for (const [section, group] of Object.entries(fields)) {
    const keys =
      section === 'virtues' ? ['conscience', 'selfControl', 'courage'] : Object.values(VTM[section]).flat();
    for (const k of keys) {
      if (k === 'appearance' && hasZeroAppearance(clan)) continue;
      const n = s[section]?.[k];
      if (!Number.isInteger(n)) continue;
      const v = section === 'virtues',
        word = (v && flag(a, 'virtueLabels')?.[k]) || k[0].toUpperCase() + k.slice(1);
      const label = displayName(word) == word ? game.i18n.localize('VTM.' + word) : displayName(word);
      const cost = v
        ? n * 2 * (clan === 'True Brujah' && k === 'conscience' ? 2 : 1)
        : section === 'abilities'
        ? n
          ? n * 2
          : 3
        : n * 4;
      add(section + '.' + k, group, label, n, v ? 5 : max, cost);
    }
  }
  if (s.willpower) add('willpower.max', 'Воля и путь', 'Сила воли', s.willpower.max, 10, s.willpower.max);
  if (a.type !== 'vampire') return rows;
  add(
    'humanity',
    'Воля и путь',
    pathName(a),
    s.humanity,
    10,
    s.humanity * 2 * (clan === 'True Brujah' ? 2 : 1)
  );
  const native = new Set(clanDisciplinesFor(clan, VTM.clanDisciplines).map(canonicalName));
  const known = new Map();
  for (const i of a.items) if (i.type === 'discipline') known.set(canonicalName(i.name), i);
  const all = new Set([...known.keys(), ...DISCIPLINES.map((d) => d.name)]);
  for (const name of all) {
    const item = known.get(name),
      n = item?.system.level || 0;
    const mult = ['Caitiff', 'Pander'].includes(clan) ? 6 : native.has(name) ? 5 : 7;
    add(
      'disc:' + name,
      n ? (native.has(name) ? 'Клановые' : 'Прочие дисциплины') : 'Новые дисциплины',
      displayName(name),
      n,
      max,
      n ? n * mult : 10,
      { name, item }
    );
  }
  return rows;
}
function quote(a, id) {
  const q = optionsFor(a).find((row) => row.id === id);
  if (!q) throw Error('Черта недоступна или достигнут предел.');
  if (a.system.experience.current < q.cost) throw Error('Недостаточно опыта.');
  return q;
}
export function requestXP(a, id) {
  if (!a.isOwner && !game.user.isGM) throw Error('Требуется право владельца.');
  return serialize(a, async () => {
    if (flag(a, 'xpPending')?.id) throw Error('Уже есть заявка на рассмотрении.');
    const { n, cost, label } = quote(a, id);
    await a.setFlag(NS, 'xpPending', { id, n, cost, label, by: game.user.name, at: Date.now() });
  });
}
function changes(a, amount, entry) {
  const log = flag(a, 'xpLog') || [];
  return {
    'system.experience.current': integer(a.system.experience.current + amount, 0, 9999),
    'flags.vtm-v20.xpLog': [...log, { ...entry, amount, at: Date.now() }].slice(-150),
  };
}
export function grantXP(a, n, reason) {
  requireGM();
  n = integer(n, 1, 9999);
  return serialize(a, () =>
    a.update({
      ...changes(a, n, { label: reason || 'За сессию', kind: 'grant' }),
      'system.experience.total': integer(a.system.experience.total + n, 0, 9999),
    })
  );
}
async function setDots(a, q, next, update, { remove = false, restoreModes } = {}) {
  if (!q.name) {
    update['system.' + q.id] = next;
    if (q.id === 'humanity' || ['virtues.conscience', 'virtues.selfControl'].includes(q.id))
      update['flags.vtm-v20.virtueManualHumanity'] = true;
    if (q.id === 'virtues.courage' || q.id === 'willpower.max') {
      update['flags.vtm-v20.virtueManualWillpower'] = true;
      if (q.id === 'willpower.max' && a.system.willpower.value > next)
        update['system.willpower.value'] = next;
    }
    if (restoreModes) {
      if (q.id === 'humanity' || ['virtues.conscience', 'virtues.selfControl'].includes(q.id))
        update['flags.vtm-v20.virtueManualHumanity'] = restoreModes[1];
      if (q.id === 'virtues.courage' || q.id === 'willpower.max')
        update['flags.vtm-v20.virtueManualWillpower'] = restoreModes[0];
    }
    return a.update(update, { vtmVirtueAutoSync: true });
  }
  let rollback;
  if (q.item) {
    if (remove) {
      const backup = q.item.toObject();
      await a.deleteEmbeddedDocuments('Item', [q.item.id]);
      rollback = () => a.createEmbeddedDocuments('Item', [backup], { keepId: true });
    } else {
      const old = q.item.system.level;
      await q.item.update({ 'system.level': next });
      rollback = () => q.item.update({ 'system.level': old });
    }
  } else {
    const src = DISCIPLINES.find((d) => d.name === q.name);
    if (!src) throw Error('Карточка дисциплины не найдена.');
    const data = russianDocument(src);
    data.system.level = next;
    const [item] = await a.createEmbeddedDocuments('Item', [data]);
    if (!item) throw Error('Не удалось создать дисциплину.');
    update['flags.vtm-v20.xpLog'].at(-1).created = item.id;
    rollback = () => a.deleteEmbeddedDocuments('Item', [item.id]);
  }
  try {
    await a.update(update);
  } catch (e) {
    await rollback();
    throw e;
  }
}
export function approveXP(a, expected) {
  requireGM();
  return serialize(a, async () => {
    const r = flag(a, 'xpPending');
    if (!r?.id || expected !== r.at) throw Error('Заявка сменилась. Обнови окно.');
    const q = quote(a, r.id);
    if (q.cost !== r.cost || q.n !== r.n)
      throw Error('Цена или уровень изменились. Отмени заявку и подай новую.');
    const modes = ['virtueManualWillpower', 'virtueManualHumanity'].map((k) => !!flag(a, k));
    const patch = changes(a, -q.cost, {
      kind: 'buy',
      id: q.id,
      label: q.label,
      n: q.n,
      modes,
      itemId: q.item?.id || null,
    });
    patch['flags.vtm-v20.xpPending'] = null;
    await setDots(a, q, q.n + 1, patch);
  });
}
export function refundXP(a) {
  requireGM();
  return serialize(a, async () => {
    const log = flag(a, 'xpLog') || [];
    const r = log.findLast((e) => e.kind === 'buy' && !e.refunded);
    if (!r) throw Error('Нет покупок для возврата.');
    const allowed = /^(attributes|abilities|virtues)\.[a-zA-Z]+$|^willpower\.max$|^humanity$/;
    let q = { id: r.id },
      actual;
    if (r.id.startsWith('disc:')) {
      q.name = r.id.slice(5);
      q.item = a.items.get(r.created || r.itemId);
      if (!q.item || canonicalName(q.item.name) !== q.name) throw Error('Дисциплина изменилась.');
      actual = q.item.system.level;
    } else {
      if (!allowed.test(r.id)) throw Error('Неизвестная черта.');
      actual = r.id.split('.').reduce((s, k) => s?.[k], a.system);
    }
    if (actual !== r.n + 1) throw Error('Рейтинг изменился после покупки. Сверь значения вручную.');
    const patch = changes(a, integer(-r.amount, 1, 9999), { kind: 'refund', label: 'Возврат · ' + r.label });
    patch['flags.vtm-v20.xpLog'] = patch['flags.vtm-v20.xpLog'].map((e) =>
      e === r ? { ...e, refunded: true } : e
    );
    await setDots(a, q, r.n, patch, { remove: !!r.created, restoreModes: r.modes });
  });
}
