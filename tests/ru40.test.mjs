import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogs, clanDocuments } from '../module/ru/content.mjs';
import { VTM } from '../module/config.mjs';
import { canonicalName, displayName } from '../module/ru/naming.mjs';
import { ChargenWizard } from '../module/chargen.mjs';
import { updatesForVirtueClick } from '../module/virtue-derivation.mjs';
import { replaceBuild, restoreSnapshot, syncCondition, undo, NS } from '../module/transactions.mjs';
import { applyTargetEffect, localEffect } from '../module/target-actions.mjs';
import { computeSoakPool, applyHealthDamage } from '../module/combat.mjs';
import { computeMovement } from '../module/movement.mjs';
import { HEALTH_KEYS, countDamage } from '../module/health-track.mjs';
import { optionsFor, requestXP, approveXP, grantXP, refundXP, pathName } from '../module/advancement.mjs';
import {
  startSoul,
  finishSoul,
  soulRoll,
  torpor,
  datePlus,
  readyDate,
  bond,
  nextTie,
  rite,
  book,
  writeBook,
} from '../module/night.mjs';
import { effects, resolvePower, expire, dismiss, advanceRitual, armAction } from '../module/power-scenes.mjs';
import { effectiveTraitValue } from '../module/discipline-effects.mjs';
import { spendBlood } from '../module/blood-ledger.mjs';
let n = 0;
const id = () => String(++n),
  gm = { id: 'g', active: true, isGM: true },
  p = { id: 'p', active: true, isGM: false };
globalThis.Hooks = { on() {}, off() {} };
globalThis.ui = { notifications: { warn() {}, info() {} } };
globalThis.foundry = { utils: { randomID: id, deepClone: structuredClone } };
globalThis.canvas = { tokens: { placeables: [] } };
globalThis.game = {
  combat: null,
  user: gm,
  users: [gm, p],
  actors: [],
  items: [],
  settings: { get: () => 'raw' },
  journal: [],
  i18n: { localize: (k) => k },
};
game.users.get = (k) => game.users.find((u) => u.id === k);
game.users.activeGM = gm;
const refs = new Map();
globalThis.fromUuid = async (key) => refs.get(key);
globalThis.Roll = class {
  async evaluate() {
    return { total: 7, dice: [{ results: [{ result: 10 }, { result: 9 }] }] };
  }
};
function patch(obj, data) {
  for (const [path, v] of Object.entries(data)) {
    const steps = path.split('.'),
      key = steps.pop();
    let x = obj;
    for (const k of steps) x = x[k] ??= {};
    if (key.startsWith('-=')) delete x[key.slice(2)];
    else x[key] = structuredClone(v);
  }
}
const doc = {
  getFlag(ns, k) {
    return this.flags?.[ns]?.[k];
  },
  async setFlag(ns, k, v) {
    this.flags[ns] ??= {};
    this.flags[ns][k] = structuredClone(v);
  },
  async update(data) {
    await new Promise((r) => setTimeout(r, 1));
    patch(this, data);
  },
};
function actor() {
  const uuid = 'Actor.' + id();
  const a = {
    ...doc,
    uuid,
    id: uuid.slice(6),
    name: uuid,
    type: 'vampire',
    items: [],
    flags: {},
    effects: [],
    isOwner: true,
    statuses: new Set(),
    hasPlayerOwner: true,
    system: {
      clan: 'Toreador',
      generation: 8,
      blood: { value: 12, max: 15 },
      bloodPerTurn: 3,
      willpower: { max: 7, value: 5 },
      humanity: 7,
      experience: { current: 60, total: 80 },
      attributes: Object.fromEntries(
        Object.values(VTM.attributes)
          .flat()
          .map((x) => [x, 3])
      ),
      abilities: { law: 0, brawl: 2, occult: 3, athletics: 1, medicine: 2 },
      virtues: { courage: 3, conscience: 3, selfControl: 4 },
      health: { extra: [], levels: Object.fromEntries(HEALTH_KEYS.map((k) => [k, 0])) },
    },
    toObject() {
      return structuredClone({
        system: this.system,
        flags: this.flags,
        items: this.items.map((i) => i.toObject()),
      });
    },
    async createEmbeddedDocuments(type, rows) {
      return rows.map((row) => {
        const key = row._id || id(),
          x = {
            ...doc,
            ...structuredClone(row),
            id: key,
            uuid: this.uuid + '.' + key,
            toObject() {
              return structuredClone({ ...row, system: this.system, _id: key });
            },
          };
        if (type === 'Item') this.items.push(x);
        else {
          this.effects.push(x);
          for (const s of row.statuses) this.statuses.add(s);
        }
        refs.set(x.uuid, x);
        x.delete = () => this.deleteEmbeddedDocuments(type, [key]);
        return x;
      });
    },
    async deleteEmbeddedDocuments(type, keys) {
      const arr = type === 'Item' ? this.items : this.effects;
      for (const k of keys) {
        const i = arr.findIndex((x) => x.id === k);
        if (i >= 0) {
          for (const s of arr[i].statuses || []) this.statuses.delete(s);
          arr.splice(i, 1);
        }
      }
    },
  };
  a.items.get = (k) => a.items.find((x) => x.id === k);
  refs.set(uuid, a);
  game.actors.push(a);
  return a;
}
async function learn(a, name, n = 4) {
  const d = structuredClone(catalogs.DISCIPLINES.find((x) => x.name === name));
  d.system.level = n;
  return (await a.createEmbeddedDocuments('Item', [d]))[0];
}
const empty = () => ({ bonds: [], rites: [], souls: {} });
const o = { prior: true, rounds: 0, hits: 3, amount: 2, note: 'Стой' };
test('creation bonuses survive later virtue edits and double submission', async () => {
  const a = actor(),
    w = new ChargenWizard(a, { _closeChargen() {} });
  Object.assign(w.d, {
    clan: 'Toreador',
    virtues: a.system.virtues,
    disc: [{ name: 'Auspex', dots: 3 }],
    fb: { willpower: 3, humanity: 2 },
  });
  await Promise.all([w._finish(), w._finish()]);
  const f = a.flags[NS];
  assert.equal(a.items.length, 1);
  assert.equal(
    updatesForVirtueClick(a.system, 'courage', 4, { willpowerAdjustment: f.virtueWillpowerAdjustment })[
      'system.willpower.max'
    ],
    7
  );
  assert.equal(
    updatesForVirtueClick(a.system, 'conscience', 4, { humanityAdjustment: f.virtueHumanityAdjustment })[
      'system.humanity'
    ],
    10
  );
});
test('failed creation preserves existing build and snapshot restores ratings', async () => {
  const a = actor();
  await learn(a, 'Auspex');
  const add = a.createEmbeddedDocuments;
  a.createEmbeddedDocuments = async () => {
    throw Error('offline');
  };
  await assert.rejects(replaceBuild(a, [{ name: 'X' }], [a.items[0].id], { 'system.clan': 'Ventrue' }));
  assert.equal(a.items[0].system.level, 4);
  assert.equal(a.system.clan, 'Toreador');
  a.createEmbeddedDocuments = add;
  await replaceBuild(a, [], [a.items[0].id], { 'system.clan': 'Ventrue' });
  await restoreSnapshot(a);
  assert.equal(a.system.clan, 'Toreador');
  assert.equal(a.items[0].system.level, 4);
});
test('only the struck token is defeated; managed effects clear on healing', async () => {
  const a = actor(),
    b = actor();
  a.id = b.id = 'same';
  a.isToken = b.isToken = true;
  const cs = [a, b].map((actor, i) => ({
    ...doc,
    flags: {},
    actor,
    actorId: 'same',
    tokenId: 't' + i,
    defeated: false,
  }));
  game.combat = { combatants: cs };
  try {
    await applyHealthDamage(b, 7, 'lethal', { token: { id: 't1', actor: b } });
    assert.deepEqual(
      cs.map((x) => x.defeated),
      [false, true]
    );
    assert.ok(b.statuses.has('vtm-incapacitated'));
    await b.setFlag(NS, 'wpIgnoreWounds', true);
    assert.equal(computeMovement(b).curValue, 0);
    await applyTargetEffect({ source: b, actor: b, kind: 'heal', amount: 2 });
    assert.equal(cs[1].defeated, false);
    assert.equal(b.effects.length, 0);
    cs[1].defeated = true;
    await syncCondition(b);
    assert.ok(cs[1].defeated);
  } finally {
    game.combat = null;
  }
});
test('same message once and competing hits add up, including a retry during storage', async () => {
  const a = actor(),
    op = { requesterId: 'p', kind: 'damage', amount: 2, damageType: 'lethal' };
  await Promise.all(['one', 'one', 'two'].map((requestId) => localEffect(a, { ...op, requestId })));
  assert.equal(countDamage(a.system).leth, 4);
  await localEffect(a, { ...op, requestId: 'one' });
  assert.equal(countDamage(a.system).leth, 4);
  await undo(a);
  assert.equal(countDamage(a.system).leth, 2);
});
test('WP only and blood payments stay consistent, undo advances the journal revision', async () => {
  const a = actor();
  await spendBlood(a, 0, { wp: 2 });
  assert.equal(a.system.willpower.value, 3);
  assert.equal(a.system.blood.value, 12);
  await spendBlood(a, 1);
  await undo(a);
  assert.equal(a.system.blood.value, 12);
  assert.equal(a.flags[NS].bloodLedger.revision, 3);
});
test('concurrent ammunition changes respect capacity and undo', async () => {
  const a = actor(),
    [w] = await a.createEmbeddedDocuments('Item', [
      { type: 'weapon', system: { ammo: '3', capacity: '7+1' } },
    ]);
  const go = () => applyTargetEffect({ source: a, actor: a, item: w, kind: 'ammo', amount: 2 });
  const r = await Promise.allSettled([go(), go()]);
  assert.equal(r.filter((x) => x.status === 'rejected').length, 1);
  assert.equal(w.system.ammo, '1');
  await undo(a);
  assert.equal(w.system.ammo, '3');
});
test('XP requests need approval, re-price on approval and refund once', async () => {
  const a = actor();
  game.user = p;
  try {
    await requestXP(a, 'abilities.law');
    assert.throws(() => approveXP(a));
    assert.throws(() => book());
    assert.equal(a.system.experience.current, 60);
  } finally {
    game.user = gm;
  }
  const at = a.getFlag(NS, 'xpPending').at;
  a.system.abilities.law = 1;
  await assert.rejects(approveXP(a, at));
  a.system.abilities.law = 0;
  await approveXP(a, at);
  assert.equal(a.system.experience.current, 57);
  await assert.rejects(approveXP(a, at));
  await refundXP(a);
  await assert.rejects(refundXP(a));
  assert.equal(a.system.abilities.law, 0);
  await grantXP(a, 4);
  assert.deepEqual(a.system.experience, { current: 64, total: 84 });
});
test('new discipline, clan, out-of-clan, clanless prices and rollback', async () => {
  const a = actor();
  const price = () => optionsFor(a).find((q) => q.name === 'Auspex').cost;
  assert.equal(price(), 10);
  await requestXP(a, 'disc:Auspex');
  await approveXP(a, a.flags[NS].xpPending.at);
  assert.equal(price(), 5);
  a.system.clan = 'Gangrel';
  assert.equal(price(), 7);
  a.system.clan = 'Caitiff';
  assert.equal(price(), 6);
  await refundXP(a);
  assert.equal(a.items.length, 0);
  assert.equal(a.system.experience.current, 60);
});
test('XP virtue does not regenerate resources and path label is retained', async () => {
  const a = actor();
  a.system.pathName = 'Путь Кодекса Миэля';
  assert.equal(pathName(a), a.system.pathName);
  await requestXP(a, 'virtues.courage');
  await approveXP(a, a.flags[NS].xpPending.at);
  assert.deepEqual(a.system.willpower, { value: 5, max: 7 });
  assert.equal(a.system.virtues.courage, 4);
});
test('all 32 lines have a reversible name and catalogued disciplines', () => {
  assert.equal(clanDocuments.length, 32);
  for (const c of clanDocuments) {
    assert.equal(canonicalName(displayName(c.name)), c.name);
    assert.ok(c.system.weakness);
    for (const d of c.system.disciplines)
      assert.ok(
        catalogs.DISCIPLINES.some((x) => x.name === d),
        d
      );
  }
});
test('night dates, end of month and torpor', async () => {
  assert.equal(datePlus('2028-01-31', 1), '2028-02-29');
  assert.equal(readyDate('2028-01-01', 7), '2028-01-15');
  const a = actor();
  await torpor(a, true, '2028-01-01', '2028-01-15', 'Бой');
  assert.equal(computeMovement(a).curValue, 0);
  await torpor(a, false, '2028-01-16');
  assert.ok(computeMovement(a).curValue > 0);
});
test('one bond step per night, distinct directions, Tremere and ritual', async () => {
  const a = actor(),
    b = actor(),
    db = empty();
  b.system.clan = 'Tremere';
  const d = '2028-02-01';
  assert.equal(bond(db, a, b, d), 1);
  assert.equal(bond(db, b, a, d), 2);
  assert.throws(() => bond(db, a, b, d));
  await rite(db, [a, b], d);
  assert.equal(db.bonds.length, 4);
  assert.equal(nextTie(7, 8), 8);
  assert.equal(nextTie(7, 1), 6);
});
test('private journal refuses accidental exposure', () => {
  game.journal = [{ getFlag: () => true, ownership: { default: 2 } }];
  try {
    assert.throws(() => book());
  } finally {
    game.journal = [];
  }
});
test('diablerie stages generation changes only after confirmation', async () => {
  const a = actor(),
    b = actor(),
    db = empty();
  b.system.generation = 6;
  assert.throws(() => startSoul(db, a, b));
  b.system.blood.value = 0;
  startSoul(db, a, b);
  await assert.rejects(finishSoul(db, a, '2028-01-01', 7, 6, '2029-01-01'));
  for (let i = 0; i < 4; i++) await soulRoll(db, a);
  assert.equal(a.system.generation, 8);
  await finishSoul(db, a, '2028-01-01', 7, 6, '2029-01-01');
  assert.equal(a.system.generation, 7);
  assert.equal(b.system.generation, 6);
});
test('Obeah pays only for actual wounds and restores them on payment failure', async () => {
  const a = actor(),
    b = actor();
  await learn(a, 'Obeah');
  await applyHealthDamage(b, 1, 'aggravated');
  const heal = () =>
    applyTargetEffect({ source: a, actor: b, kind: 'obeah', amount: 3, damageType: 'aggravated' });
  a.system.blood.value = 1;
  await assert.rejects(heal());
  assert.equal(countDamage(b.system).agg, 1);
  a.system.blood.value = 6;
  await heal();
  assert.equal(countDamage(b.system).agg, 0);
  assert.equal(a.system.blood.value, 4);
  await applyHealthDamage(a, 2, 'lethal');
  await applyTargetEffect({ source: a, actor: a, kind: 'obeah', amount: 1 });
  assert.equal(a.system.blood.value, 3);
});
test('Valeren armor skips fire and aggravated damage; expires on round', async () => {
  const a = actor();
  await learn(a, 'Valeren');
  game.combat = { started: true, id: 'c', round: 2, combatants: [{ actor: a }] };
  try {
    await resolvePower(a, 'armor', [], { ...o, rounds: 2 });
    assert.equal(computeSoakPool(a, { dmgType: 'lethal' }).pool, 6);
    assert.equal(computeSoakPool(a, { dmgType: 'aggravated', fireOrSunlight: true }).pool, 0);
    game.combat.round = 4;
    await expire(game.combat);
    assert.equal(effects(a).length, 0);
  } finally {
    game.combat = null;
  }
});
test('temporary physical modifications never rewrite purchased dots', async () => {
  const a = actor(),
    b = actor();
  await learn(a, 'Vicissitude');
  await resolvePower(a, 'shape', [b], { ...o, attr: 'strength', delta: 2 });
  assert.equal(effectiveTraitValue(b, 'attributes.strength'), 5);
  await dismiss(b, effects(b)[0].id);
  assert.equal(b.system.attributes.strength, 3);
});
test('presence reaches several targets and dominate checks generation first', async () => {
  const a = actor(),
    b = actor(),
    c = actor();
  await learn(a, 'Presence');
  await learn(a, 'Dominate');
  await resolvePower(a, 'group', [b, c], o);
  assert.equal(effects(c).length, 1);
  assert.equal(effects(b).length, 1);
  b.system.generation = 6;
  await assert.rejects(resolvePower(a, 'order', [b], o));
  assert.equal(effects(b).length, 1);
});
test('tentacles use individual health, ritual uses the item pool, spirit binds by UUID', async () => {
  const a = actor(),
    b = actor();
  await learn(a, 'Obtenebration');
  await learn(a, 'Necromancy');
  await resolvePower(a, 'arm', [], o);
  assert.equal(effects(a).length, 3);
  assert.equal(effects(a)[0].hp, 4);
  await resolvePower(a, 'spirit', [], { ...o, spirit: b });
  assert.equal(effects(a).at(-1).spirit, b.uuid);
  const [i] = await a.createEmbeddedDocuments('Item', [
    {
      type: 'ritual',
      name: 'Обряд',
      system: { primary: 'attributes.intelligence', secondary: 'abilities.occult', level: 2 },
    },
  ]);
  await resolvePower(a, 'ritual', [], { ...o, item: i.id, minutes: 10 });
  await advanceRitual(a, effects(a).at(-1), 10);
  assert.equal(effects(a).at(-1).result.total, 2);
});
