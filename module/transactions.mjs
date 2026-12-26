// Each document has a short-lived queue. Operations on different tokens run independently.
const active = new Map(),
  answers = new Map();
export function serialize(doc, task) {
  const key = doc.uuid || doc;
  const job = (active.get(key) || Promise.resolve()).catch(() => {}).then(task);
  active.set(key, job);
  return job.finally(() => {
    if (active.get(key) === job) active.delete(key);
  });
}
export function onceOnly(id, fingerprint, task) {
  if (!id) return task();
  const old = answers.get(id);
  if (old) {
    if (old.fingerprint !== fingerprint) throw Error('Этот номер уже занят другим действием.');
    return old.job;
  }
  const entry = { fingerprint };
  entry.job = Promise.resolve()
    .then(task)
    .then(
      (result) => {
        entry.done = true;
        if (answers.size > 512)
          for (const [k, v] of answers)
            if (v.done) {
              answers.delete(k);
              break;
            }
        return result;
      },
      (err) => {
        answers.delete(id);
        throw err;
      }
    );
  answers.set(id, entry);
  return entry.job;
}
export function combatantFor(actor, token, combat = globalThis.game?.combat) {
  const list = combat?.combatants;
  if (!list) return;
  const id = token?.id || actor.token?.id;
  if (id) return list.find((c) => (c.tokenId || c.token?.id) === id);
  return list.find(
    (c) =>
      c.actor === actor ||
      (actor.uuid && c.actor?.uuid === actor.uuid) ||
      (!actor.isToken && !c.actor?.isToken && actor.id && c.actorId === actor.id)
  );
}
export const NS = 'vtm-v20';
const auto = 'autoDefeat';
export async function syncCondition(actor, token) {
  if (
    !actor?.system?.health?.levels ||
    !actor.createEmbeddedDocuments ||
    (!globalThis.game?.user?.isGM && actor.isOwner === false)
  )
    return;
  const down = actor.system.health.levels.incapacitated > 0;
  const status = 'vtm-incapacitated';
  const effects = Array.from(actor.effects || []);
  const generated = effects.filter(
    (e) =>
      e.getFlag?.(NS, 'fromWounds') ||
      e.flags?.[NS]?.fromWounds ||
      (e.origin === 'status' && e.flags?.core?.statusId === status && e.name === 'Incapacitated')
  );
  const c = combatantFor(actor, token);
  const asleep = actor.getFlag?.(NS, 'torpor')?.active;
  if (down && !actor.statuses?.has(status) && !generated.length) {
    const pic = 'systems/vtm-v20/VTM icons/incapacitated.svg';
    await actor.createEmbeddedDocuments('ActiveEffect', [
      {
        name: 'Недееспособность',
        img: pic,
        icon: pic,
        statuses: [status],
        flags: { [NS]: { fromWounds: true } },
      },
    ]);
  } else if (!down && generated.length)
    await actor.deleteEmbeddedDocuments(
      'ActiveEffect',
      generated.map((e) => e.id)
    );
  if (!c || !game.user?.isGM) return;
  const tag = c.getFlag?.(NS, auto) ?? c.flags?.[NS]?.[auto];
  if ((down || asleep) && !c.defeated) await c.update({ defeated: true, ['flags.' + NS + '.' + auto]: true });
  else if (!down && !asleep && tag) await c.update({ defeated: false, ['flags.' + NS + '.' + auto]: false });
}
const revisions = new Map();
const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
function read(doc, k) {
  return copy(k.split('.').reduce((v, p) => v?.[p], doc));
}
export function capture(doc, keys) {
  return Object.fromEntries(keys.map((k) => [k, read(doc, k)]));
}
export function remember(actor, doc, title, before) {
  if (!globalThis.game?.user?.isGM || !actor.uuid) return;
  const after = capture(doc, Object.keys(before));
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  revisions.delete(actor.uuid);
  revisions.set(actor.uuid, { doc, title, before, after });
  if (revisions.size > 100) revisions.delete(revisions.keys().next().value);
}
export function lastAction(actor) {
  return revisions.get(actor.uuid)?.title;
}
export function undo(actor) {
  if (!game.user.isGM) throw Error('Только для Рассказчика.');
  return serialize(actor, async () => {
    const r = revisions.get(actor.uuid);
    if (!r) throw Error('Нет сохранённого действия.');
    const { doc, before, after } = r;
    if (
      (doc !== actor && actor.items.get(doc.id) !== doc) ||
      JSON.stringify(capture(doc, Object.keys(before))) !== JSON.stringify(after)
    )
      throw Error('Значения уже изменились. Отмена остановлена.');
    const changes = {};
    for (const [k, v] of Object.entries(before)) {
      if (v !== undefined) changes[k] = v;
      else changes[k.replace(/([^.]+)$/, '-=$1')] = null;
    }
    const ledger = 'flags.vtm-v20.bloodLedger';
    if (after[ledger]) {
      const prev = before[ledger] || { version: 1, scopes: {}, freeReceipts: {} };
      changes[ledger] = { ...prev, revision: after[ledger].revision + 1 };
      delete changes['flags.vtm-v20.-=bloodLedger'];
    }
    // A missing child does not remove a key in Foundry's recursive merge.
    function prune(key, was, now) {
      if (!was || !now || typeof was !== 'object' || Array.isArray(was)) return;
      for (const field of Object.keys(now)) {
        if (!Object.hasOwn(was, field)) changes[key + '.-=' + field] = null;
        else prune(key + '.' + field, was[field], now[field]);
      }
    }
    for (const key of Object.keys(before)) prune(key, changes[key], after[key]);
    await doc.update(changes, { vtmVirtueAutoSync: true });
    revisions.delete(actor.uuid);
    await syncCondition(actor);
  });
}
export async function snapshot(actor, previousClan) {
  if (!actor.setFlag || !actor.toObject) return;
  const data = actor.toObject();
  if (previousClan) data.system.clan = previousClan;
  const items = data.items.filter((i) => ['discipline', 'background', 'merit'].includes(i.type));
  const keys = [
    'virtueLabels',
    'virtueManualHumanity',
    'virtueManualWillpower',
    'virtueWillpowerAdjustment',
    'virtueHumanityAdjustment',
  ];
  const flags = Object.fromEntries(keys.map((k) => [k, data.flags?.[NS]?.[k] ?? null]));
  await actor.setFlag(NS, 'lastBuild', {
    at: Date.now(),
    payload: JSON.stringify({ system: data.system, items, flags }),
  });
}
export async function restoreSnapshot(actor) {
  if (!game.user.isGM) throw Error('Только для Рассказчика.');
  const saved = JSON.parse(actor.getFlag(NS, 'lastBuild').payload);
  const ids = Array.from(actor.items)
    .filter((i) => ['discipline', 'background', 'merit'].includes(i.type))
    .map((i) => i.id);
  const docs = saved.items.map(({ _id, folder, ...data }) => data);
  const updates = {};
  for (const key of [
    'clan',
    'generation',
    'nature',
    'demeanor',
    'sire',
    'concept',
    'virtues',
    'abilities',
    'attributes',
    'willpower',
    'blood',
    'humanity',
  ])
    if (saved.system[key] !== undefined) updates['system.' + key] = saved.system[key];
  for (const [key, value] of Object.entries(saved.flags)) updates['flags.' + NS + '.' + key] = value;
  await replaceBuild(actor, docs, ids, updates);
}
export async function replaceBuild(actor, items, ids, updates) {
  await snapshot(actor);
  const old = Array.from(actor.items)
    .filter((i) => ids.includes(i.id))
    .map((i) => i.toObject?.() ?? structuredClone(i));
  const before = capture(actor, Object.keys(updates));
  const existing = new Set(Array.from(actor.items, (i) => i.id));
  const op = globalThis.foundry?.utils?.randomID?.() || String(Date.now());
  let updated = false;
  try {
    if (items.length) {
      for (const doc of items) {
        delete doc.folder;
        doc.flags ??= {};
        doc.flags[NS] ??= {};
        doc.flags[NS].buildOrigin = op;
      }
      const created = await actor.createEmbeddedDocuments('Item', items);
      if (created && created.length !== items.length) throw Error('Записаны не все предметы.');
    }
    await actor.update(updates, { vtmSkipClanAuto: true, vtmVirtueAutoSync: true });
    updated = true;
    if (ids.length) await actor.deleteEmbeddedDocuments('Item', ids);
    if (actor.items?.get && ids.some((id) => actor.items.get(id)))
      throw Error('Удалены не все старые предметы.');
  } catch (err) {
    const added = Array.from(actor.items)
      .filter((i) => !existing.has(i.id) && i.flags?.[NS]?.buildOrigin === op)
      .map((i) => i.id);
    const missing = old.filter((i) => !Array.from(actor.items).some((x) => x.id === (i._id || i.id)));
    if (missing.length) await actor.createEmbeddedDocuments('Item', missing, { keepId: true });
    if (updated)
      await actor.update(Object.fromEntries(Object.entries(before).map(([k, v]) => [k, v ?? null])), {
        vtmSkipClanAuto: true,
        vtmVirtueAutoSync: true,
      });
    if (added.length) await actor.deleteEmbeddedDocuments('Item', added);
    throw err;
  }
}
