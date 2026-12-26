import { flag, requireGM, integer } from './advancement.mjs';
import { NS, serialize } from './transactions.mjs';
import { canonicalName } from './ru/naming.mjs';
import { disciplineLevel, effectiveTraitValue } from './discipline-effects.mjs';
import { preparePower } from './ru/powers.mjs';
import { spendBlood } from './blood-ledger.mjs';
import { privateRoll } from './night.mjs';
import { applyTargetEffect } from './target-actions.mjs';

export const modes = {
  fog: ['Покров ночи', 'Obtenebration', 2],
  arm: ['Щупальца Бездны', 'Obtenebration', 3],
  heal: ['Здоровье тела', 'Obeah', 3],
  pain: ['Обжигающее прикосновение', 'Valeren', 3],
  armor: ['Призрачная броня', 'Valeren', 4],
  order: ['Приказ', 'Dominate', 1],
  group: ['Благоговение', 'Presence', 1],
  shape: ['Изменение плоти', 'Vicissitude', 2],
  ritual: ['Ритуал', 'Thaumaturgy', 1],
  spirit: ['Привязка духа', 'Necromancy', 1],
};
export const effects = (a) => flag(a, 'nightEffects') || [];
export function known(a) {
  return Object.keys(modes).filter((k) =>
    k === 'ritual' ? a.items.some((i) => i.type === 'ritual') : disciplineLevel(a, modes[k][1]) >= modes[k][2]
  );
}
export const playingActors = () => [
  ...new Map(
    [
      ...game.actors,
      ...(globalThis.canvas?.tokens?.placeables || []).map((t) => t.actor).filter(Boolean),
    ].map((a) => [a.uuid, a])
  ).values(),
];
export function saveEffect(a, e) {
  requireGM();
  return serialize(a, async () => {
    const list = effects(a);
    const rest = list.filter((i) => i.id !== e.id && !(e.kind === 'armor' && i.kind === 'armor'));
    await a.setFlag(NS, 'nightEffects', [...rest, e]);
  });
}
export async function dismiss(a, id) {
  requireGM();
  const e = effects(a).find((e) => e.id === id);
  if (!e) return;
  if (e.zone) {
    const t = await fromUuid(e.zone);
    if (t?.getFlag(NS, 'sceneEffect') === id) await t.delete();
  }
  if (e.hold) {
    const effect = await fromUuid(e.hold);
    if (effect?.getFlag(NS, 'sceneEffect') === id) await effect.delete();
  }
  await serialize(a, () =>
    a.setFlag(
      NS,
      'nightEffects',
      effects(a).filter((x) => x.id !== id)
    )
  );
}
export async function expire(combat, ended = false) {
  if (!game.user.isGM || (game.users.activeGM && game.users.activeGM.id !== game.user.id)) return;
  const active = new Set(Array.from(combat.combatants, (c) => c.actor).filter(Boolean));
  for (const a of active)
    for (const e of effects(a))
      if (e.combat === combat.id && (ended || (e.end && combat.round >= e.end))) await dismiss(a, e.id);
}
function power(a, k, t) {
  const [, disc, level] = modes[k];
  const i = a.items.find((x) => x.type === 'discipline' && canonicalName(x.name) === disc);
  const p = preparePower(a, i, 'lvl' + level, t);
  if (p.error) throw Error(p.error);
  return p.power;
}
export async function resolvePower(a, k, targets, o) {
  requireGM();
  if (!known(a).includes(k)) throw Error('Сила не изучена.');
  if (flag(a, 'torpor')?.active) throw Error('Персонаж в торпоре.');
  const [label, disc] = modes[k];
  const selected = k === 'armor' || k === 'ritual' || k === 'arm' || k === 'spirit' ? [a] : targets;
  if (!selected.length || (!['group'].includes(k) && selected.length !== 1)) throw Error('Выбери одну цель.');
  const t = selected[0];
  const combat = game.combat;
  if (k === 'ritual' && o.item) {
    const ritual = a.items.get(o.item),
      level = ritual?.system.level || 1;
    if (
      ritual?.system.ritualType === 'abyssal' &&
      (disciplineLevel(a, 'Obtenebration') < level || effectiveTraitValue(a, 'abilities.occult') < level)
    )
      throw Error('Для ритуала Бездны нужны Власть над Тенью и Оккультизм соответствующего уровня.');
  }
  const rounds = integer(o.rounds, 0, 999);
  const entry = () => ({
    id: foundry.utils.randomID(),
    kind: k,
    label,
    source: a.uuid,
    by: a.name,
    note: o.note,
    combat: combat?.started ? combat.id : null,
    end: combat?.started && rounds ? combat.round + rounds : null,
  });
  if (k === 'heal') {
    const result = await applyTargetEffect({
      source: a,
      actor: t,
      item: a.items.find((i) => canonicalName(i.name) === 'Obeah'),
      kind: 'obeah',
      amount: integer(o.amount, 1, 20),
      damageType: o.type,
    });
    return 'Исцелено уровней: ' + result.applied + ' · кровь: ' + result.cost;
  }
  if (k === 'ritual') {
    const item = a.items.get(o.item);
    if (item?.type !== 'ritual' || !o.note) throw Error('Выбери ритуал и укажи компоненты или «нет».');
    const minutes = integer(o.minutes, 1, 99999);
    await saveEffect(a, {
      ...entry(),
      label: item.name,
      item: item.id,
      minutes,
      remaining: minutes,
      duration: o.duration,
    });
    return 'Ритуал начат. Учитывается игровое время.';
  }
  if (k === 'spirit') {
    if (!o.spirit || o.spirit === a) throw Error('Укажи другого актёра для духа.');
    await saveEffect(a, { ...entry(), label: 'Дух · ' + o.spirit.name, spirit: o.spirit.uuid });
    return 'Дух привязан к заклинателю.';
  }
  if (k === 'order' && !o.note) throw Error('Запиши приказ.');
  if (k === 'shape') {
    if (!['strength', 'dexterity', 'stamina'].includes(o.attr))
      throw Error('Выбери физическую характеристику.');
    integer(o.delta, -5, 5);
    if (!o.delta || t.system.attributes[o.attr] + o.delta < 0 || t.system.attributes[o.attr] + o.delta > 10)
      throw Error('Проверь изменение характеристики.');
  }
  if (k === 'fog' && !globalThis.canvas?.tokens?.placeables?.some((x) => x.actor === t))
    throw Error('Укажи токен на текущей сцене.');
  const p = power(a, k, t);
  const cost =
    k === 'pain' ? integer(o.amount, 1, 10) : Number(p.cost?.match(/(\d+)\s*(?:blood|кров)/i)?.[1] || 0);
  let hits = integer(o.hits, 0, 50),
    summary = [];
  if (!o.prior) {
    const pool =
      (p.primary ? effectiveTraitValue(a, p.primary) : 0) +
      (p.secondary ? effectiveTraitValue(a, p.secondary) : 0) +
      (a.system.woundPenalty || 0);
    if (p.primary && pool < 1) throw Error('Нет кубиков для проверки.');
    if (cost && !(await spendBlood(a, cost, { reason: label }))) throw Error('Стоимость не оплачена.');
    if (p.primary) {
      const r = await privateRoll(pool, p.difficulty);
      hits = r.total;
      summary.push('Кубики ' + r.dice.join(' · ') + ' / сложность ' + r.diff + ' / успехи ' + hits);
      if (!hits) return summary.join(' — ') + (r.botch ? ' · критический провал' : ' · неудача');
    } else hits = cost || 1;
  }
  if (!hits) throw Error('Нет успехов для эффекта.');
  for (const target of selected) {
    let n = hits;
    if (o.resist && ['order', 'group'].includes(k)) {
      const defense = await privateRoll(
        Math.max(1, target.system.willpower.max - (canonicalName(target.system.clan) === 'Gargoyle' ? 2 : 0)),
        integer(o.diff, 2, 10)
      );
      n = Math.max(0, hits - defense.total);
      summary.push(target.name + ' · сопротивление ' + defense.total + ' · прошло ' + n);
      if (!n) continue;
    }
    const e = { ...entry(), n };
    if (k === 'fog') {
      const token = canvas.tokens.placeables.find((x) => x.actor === t);
      const [zone] = await canvas.scene.createEmbeddedDocuments('MeasuredTemplate', [
        {
          t: 'circle',
          x: token.center.x,
          y: token.center.y,
          distance: integer(o.radius, 1, 200),
          fillColor: '#130c25',
          borderColor: '#805379',
          user: game.user.id,
          flags: { [NS]: { sceneEffect: e.id } },
        },
      ]);
      e.zone = zone.uuid;
    }
    if (k === 'armor') e.armor = Math.min(5, n);
    if (k === 'pain') e.penalty = 2 * cost;
    if (k === 'shape') {
      e.attr = o.attr;
      e.delta = o.delta;
    }
    if (k === 'arm') {
      const rank = disciplineLevel(a, disc);
      e.str = rank + disciplineLevel(a, 'Potence');
      e.dex = rank + disciplineLevel(a, 'Celerity');
      e.hp = 4;
      const arms = Array.from({ length: n }, (_, j) => ({
        ...e,
        id: foundry.utils.randomID(),
        label: 'Щупальце ' + (j + 1),
      }));
      await serialize(a, () => a.setFlag(NS, 'nightEffects', [...effects(a), ...arms]));
      continue;
    }
    try {
      await saveEffect(target, e);
    } catch (err) {
      if (e.zone) await (await fromUuid(e.zone))?.delete();
      throw err;
    }
    summary.push(target.name + ' · ' + label);
  }
  return summary.join(' / ') || label + ' · ' + hits;
}
export async function armAction(a, id, target) {
  requireGM();
  const e = effects(a).find((x) => x.id === id && x.kind === 'arm');
  if (!e || !target || e.hold) throw Error('Проверь цель и текущий захват.');
  const attack = await privateRoll(e.dex + Number(a.system.abilities.brawl || 0), 6);
  const defense = await privateRoll(
    Math.max(
      1,
      effectiveTraitValue(target, 'attributes.dexterity') + Number(target.system.abilities.athletics || 0)
    ),
    6
  );
  if (attack.total <= defense.total) return 'Цель уклонилась · ' + attack.total + ' против ' + defense.total;
  const [held] = await target.createEmbeddedDocuments('ActiveEffect', [
    {
      name: 'Захват Бездны',
      img: 'icons/svg/net.svg',
      statuses: ['vtm-immobilized-struggling'],
      flags: { [NS]: { sceneEffect: id } },
    },
  ]);
  try {
    await saveEffect(a, { ...e, hold: held.uuid, note: 'Захват · ' + target.name });
  } catch (err) {
    await held.delete();
    throw err;
  }
  return 'Захват · ' + attack.total + ' против ' + defense.total;
}
export async function advanceRitual(a, e, n) {
  requireGM();
  if (e.kind !== 'ritual' || e.done) throw Error('Ритуал завершён.');
  const remaining = Math.max(0, e.remaining - integer(n, 1, 99999));
  if (remaining) return saveEffect(a, { ...e, remaining });
  const item = a.items.get(e.item);
  if (!item) throw Error('Ритуал удалён из листа.');
  const s = item.system;
  const r = await privateRoll(
    effectiveTraitValue(a, s.primary) + effectiveTraitValue(a, s.secondary),
    s.castDifficulty || Math.min(9, 3 + s.level)
  );
  await saveEffect(a, { ...e, remaining, done: true, result: r });
  return r.botch ? 'Критический провал' : 'Успехи · ' + r.total;
}
