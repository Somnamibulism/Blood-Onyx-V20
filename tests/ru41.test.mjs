import test from 'node:test';
import assert from 'node:assert/strict';
import { book, writeBook, bond, nightPlan, endNight, markContact } from '../module/night.mjs';
import { Chronicle } from '../module/chronicle.mjs';

const day = '2028-02-28',
  tomorrow = '2028-02-29';
function actor(id, blood = 3) {
  return {
    id,
    uuid: 'Actor.' + id,
    name: 'Лист ' + id,
    type: 'vampire',
    hasPlayerOwner: true,
    flags: {},
    writes: 0,
    system: { blood: { value: blood }, willpower: { max: 10 }, clan: 'Ventrue' },
    getFlag(ns, key) {
      return this.flags[key];
    },
    async update(changes) {
      this.writes++;
      this.system.blood.value = changes['system.blood.value'];
      this.flags.lastDawn = changes['flags.vtm-v20.lastDawn'];
    },
  };
}
function world() {
  const user = { isGM: true, id: 'gm', active: true };
  const users = [user];
  users.activeGM = user;
  users.get = (id) => users.find((u) => u.id === id);
  const a = actor('a'),
    b = actor('b');
  const db = { night: day, bonds: [], rites: [], souls: {} };
  const j = {
    ownership: { default: 0 },
    flags: { isKeeperBook: true, keeperData: JSON.stringify(db) },
    getFlag(ns, key) {
      return this.flags[key];
    },
    async setFlag(ns, key, val) {
      this.flags[key] = val;
    },
  };
  globalThis.game = { user, users, actors: [a, b], journal: [j] };
  globalThis.JournalEntry = {
    async create(d) {
      j.flags = d.flags['vtm-v20'];
      game.journal.push(j);
      return j;
    },
  };
  return { a, b, j };
}
const actors = () => game.actors;
const plan = () => nightPlan(book(), book().night || day, actors());
const close = (p = plan(), ids = p.costs.map((c) => c.id)) => endNight(p, new Set(ids), actors);
test('Only the elected GM can preview or complete a transition', () => {
  const { a } = world(),
    p = plan();
  game.users.activeGM = { id: 'other' };
  assert.throws(() => close(p));
  assert.throws(plan);
  game.user.isGM = false;
  assert.throws(() => close(p));
  assert.equal(a.writes, 0);
});
test('First use creates a private book and charges just one point per night', async () => {
  const { a } = world();
  game.journal = [];
  const p = plan();
  assert.equal(a.writes, 0);
  assert.equal(game.journal.length, 0);
  await close(p);
  assert.equal(book().night, tomorrow);
  assert.equal(game.journal[0].ownership.default, 0);
  assert.equal(a.system.blood.value, 2);
  assert.equal(a.flags.lastDawn, tomorrow);
  await close();
  assert.equal(book().night, '2028-03-01');
  assert.equal(a.system.blood.value, 1);
});
test('Offline assignments, shared ownership and token copies resolve to one world actor', async () => {
  const { a, b } = world();
  b.hasPlayerOwner = false;
  const npc = actor('npc'),
    clone = actor('clone'),
    human = actor('human');
  npc.hasPlayerOwner = false;
  game.user.character = npc;
  clone.isToken = true;
  human.type = 'mortal';
  game.actors.push(npc, clone, human, a);
  game.users.push({ character: b, active: false }, { character: b }, { character: a });
  assert.deepEqual(
    plan().costs.map((c) => c.id),
    [a.uuid, b.uuid]
  );
  await close();
  assert.deepEqual(
    [a, b, npc, clone, human].map((x) => x.writes),
    [1, 1, 0, 0, 0]
  );
});
test('Skip empty blood, torpor and death, allow last point and manual exclusion', async () => {
  const { a, b } = world();
  a.system.blood.value = 1;
  b.flags.torpor = { active: true };
  const zero = actor('zero', 0),
    dead = actor('dead'),
    away = actor('away');
  dead.statuses = new Set(['dead']);
  game.actors.push(zero, dead, away);
  await close(
    plan(),
    [a, b, dead, zero].map((x) => x.uuid)
  );
  assert.deepEqual(
    game.actors.map((x) => x.system.blood.value),
    [0, 3, 0, 3, 3]
  );
  assert.equal(zero.writes, 0);
});
test('One transition for simultaneous clicks, old previews and calendar rollback', async () => {
  const { a } = world();
  const p = plan();
  const r = await Promise.allSettled([close(p), close(p)]);
  assert.deepEqual(
    r.map((x) => x.status),
    ['fulfilled', 'rejected']
  );
  await assert.rejects(close(p));
  await writeBook((db) => {
    db.night = day;
  });
  assert.throws(plan, /уже завершена/);
  assert.equal(a.writes, 1);
});
test('Preview shows the exact boundary, moves regular bonds only, no hidden extra cost', async () => {
  const { a, b } = world();
  await writeBook((db) => {
    bond(db, a, b, '2027-12-30');
    bond(db, a, b, '2027-12-31');
    bond(db, b, a, '2028-01-01');
    bond(db, a, b, '2027-12-31', 'rite', 7);
  });
  const p = plan();
  assert.equal(p.ties.length, 1);
  assert.equal(p.ties[0].after, 1);
  assert.equal(book().bonds[0].n, 2);
  await close(p);
  assert.deepEqual(
    book().bonds.map((x) => x.n),
    [1, 1, 7]
  );
  assert.equal(book().bonds[0].next, '2028-04-29');
  assert.equal(a.system.blood.value, 2);
});
test('Skipped calendar periods catch up on bonds while a button still spends only one blood', async () => {
  const { a, b } = world();
  await writeBook((db) => {
    for (const n of [1, 2, 3]) bond(db, a, b, '2027-01-0' + n);
    db.night = '2029-12-31';
  });
  await close();
  assert.equal(book().night, '2030-01-01');
  assert.equal(book().bonds[0].n, 0);
  assert.equal(book().bonds[0].next, null);
  assert.equal(a.writes, 1);
});
test('Contact resets the timer without a drink or extra level, later drink still counts', async () => {
  const { a, b } = world();
  await writeBook((db) => bond(db, a, b, '2027-12-31'));
  const p = plan();
  await writeBook((db) => markContact(db.bonds[0], a, day));
  await assert.rejects(close(p), /изменились/);
  assert.equal(plan().ties.length, 0);
  const db = book();
  assert.equal(db.bonds[0].n, 1);
  assert.equal(db.bonds[0].next, '2028-04-28');
  assert.equal(bond(db, a, b, day), 2);
  assert.throws(() => bond(db, a, b, day));
  assert.equal(a.writes, 0);
});
test('Stale blood or torpor invalidates the plan before any charge', async () => {
  const { a, b } = world();
  const p = plan();
  a.system.blood.value = 2;
  await assert.rejects(close(p));
  const q = plan();
  b.flags.torpor = { active: true };
  await assert.rejects(close(q));
  assert.equal(a.writes, 0);
  assert.equal(book().night, day);
});
test('Active combat blocks charging before the batch, unless excluded', async () => {
  const { a, b } = world();
  game.combat = { round: 1, combatants: [{ actor: b }] };
  await assert.rejects(close(), /бой/);
  assert.equal(a.writes, 0);
  await close(plan(), [a.uuid]);
  assert.equal(b.writes, 0);
  assert.equal(a.writes, 1);
});
test('Partial failure preserves exclusions, receipts and bonds across reload', async () => {
  const { a, b } = world(),
    c = actor('c');
  game.actors.push(c);
  await writeBook((db) => bond(db, a, b, '2027-12-31'));
  const normal = b.update;
  b.update = async () => {
    throw Error('offline');
  };
  await assert.rejects(close(plan(), [a.uuid, b.uuid]), /offline/);
  assert.equal(book().night, day);
  assert.equal(book().bonds[0].n, 1);
  assert.equal(plan().costs.length, 2);
  await assert.rejects(
    writeBook((db) => {
      db.night = '2030-01-01';
    })
  );
  game.actors[0] = { ...a, flags: structuredClone(a.flags) };
  b.update = normal;
  await close();
  assert.equal(game.actors[0].writes, 1);
  assert.equal(b.writes, 1);
  assert.equal(c.writes, 0);
  assert.equal(book().bonds[0].n, 0);
  assert.equal(book().closing, undefined);
});
test('Journal failure after debits can be retried without duplicate charges', async () => {
  const { a, b, j } = world();
  const original = j.setFlag;
  j.setFlag = async function (ns, k, v) {
    if (JSON.parse(v).closedThrough) throw Error('write failed');
    return original.call(this, ns, k, v);
  };
  await assert.rejects(close());
  assert.equal(book().night, day);
  j.setFlag = original;
  await close();
  assert.deepEqual([a.writes, b.writes], [1, 1]);
  assert.equal(book().night, tomorrow);
});
test('Panel preview escapes names and cancellation writes nothing', async () => {
  const { a, b } = world();
  a.name = '<b>A</b>';
  b.system.blood.value = 0;
  const panel = new Chronicle(a);
  Object.assign(panel, { night: day, db: book(), all: actors(), view: 'dawn' });
  const html = panel.dawn();
  assert.match(html, /&lt;b&gt;A/);
  assert.match(html, /Нет крови/);
  assert.match(html, /Подтвердить переход на 2028-02-29/);
  await panel.action('cancelNight');
  assert.equal(panel.view, 'party');
  assert.equal(a.writes, 0);
  assert.equal(book().night, day);
});
test('A failed checkpoint writes no blood and a missing vassal is reported, not erased', async () => {
  const { a, b, j } = world();
  await writeBook((db) => bond(db, a, b, '2027-12-31'));
  game.actors = [b];
  const p = plan();
  assert.match(p.ties[0].skip, /вассала/);
  const original = j.setFlag;
  j.setFlag = async () => {};
  await assert.rejects(close(p), /не сохранился/);
  assert.equal(b.writes, 0);
  j.setFlag = original;
  await close(p);
  assert.equal(book().bonds[0].n, 1);
  assert.equal(b.writes, 1);
});
