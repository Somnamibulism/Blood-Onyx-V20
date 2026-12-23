import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VTM } from '../module/config.mjs';
import { canonicalName, displayName, clanDocuments } from '../module/ru/content.mjs';
import { addEntries, translateText } from '../module/ru/lexicon.mjs';
import { clanOptions, clanDisciplinesFor, clanItemInfo, hasZeroAppearance } from '../module/clan-weaknesses.mjs';

const hooks = {};
globalThis.Hooks = { on: (key, fn) => (hooks[key] ??= []).push(fn), off() {} };
globalThis.game = { items: [], packs: new Map(), user:{id:'u'}, i18n:{localize:k=>k} };
globalThis.foundry = { utils:{deepClone:structuredClone}, data:{fields:{}}, abstract:{TypeDataModel:class {}} };
globalThis.CONFIG = {VTM};
globalThis.ui = { notifications:{warn() {},info() {}} };
const { ChargenWizard } = await import('../module/chargen.mjs');
const { VampireData } = await import('../module/vampire-data.mjs');
const { addClanDisciplines, syncClanDisciplines } = await import('../module/clan-auto.mjs');

function actor() {
  let seq=0;
  return {type:'vampire', name:'Тест', uuid:'Actor.a', items:[], system:{clan:'Tzimisce'},
    getFlag(){}, async update(update){this.lastUpdate=update;},
    async createEmbeddedDocuments(_, docs) {
      const created = docs.map(d=>({...d,id:String(++seq)}));
      this.items.push(...created);
      return created;
    },
    async deleteEmbeddedDocuments(_,ids) {this.items=this.items.filter(i=>!ids.includes(i.id));}
  };
}
const wizard=a=>new ChargenWizard(a,{render(){},_closeChargen(){}});
const names=a=>a.items.map(i=>canonicalName(i.name)).sort();

test('The 22 clan keys and Russian labels round-trip without collisions',()=>{
  assert.equal(new Set(VTM.clans.map(displayName)).size,22);
  for(const key of VTM.clans) assert.equal(canonicalName(displayName(key)),key);
  assert.equal(displayName('Tzimisce'),'Новые Цимисхи');
  assert.equal(displayName('Old Clan Tzimisce'),'Старые Цимисхи');
});
test('Legacy Russian names and GM edits resolve to one clan',()=>{
  game.items=[{name:'Цимисх',type:'clan',system:{weakness:'Своя',disciplines:['Ясновидение']}}];
  try {
    assert.equal(clanOptions(VTM.clans).length,22);
    assert.deepEqual(clanDisciplinesFor('Новые Цимисхи',VTM.clanDisciplines),['Ясновидение']);
    assert.equal(clanItemInfo('Tzimisce').body,'Своя');
    assert.equal(canonicalName('Цимисхи'),'Tzimisce');
    assert.equal(canonicalName('Мой Цимисх'),'Мой Цимисх');
    assert.equal(canonicalName('constructor'),'constructor');
  } finally { game.items=[]; }
});
for(const [clan,ru,expected] of [
  ['City Gangrel','Городские Гангрелы',['Celerity','Obfuscate','Protean']],
  ['Harbingers of Skulls','Предвестники Черепов',['Auspex','Fortitude','Necromancy']],
  ['Tzimisce','Новые Цимисхи',['Animalism','Auspex','Vicissitude']],
  ['Old Clan Tzimisce','Старые Цимисхи',['Animalism','Auspex','Dominate']]
]) test(ru+' — wizard, compendium and final actor agree',async()=>{
  const a=actor(),w=wizard(a);w._setClan(ru);
  assert.equal(w.getData().clanDiscHint,expected.map(displayName).join(', '));
  const card=clanDocuments.find(c=>c.name===clan);
  assert.deepEqual(card.system.disciplines,expected);
  assert.ok(card.system.weakness);
  assert.equal(w._itemPool('disc'),3);
  w.d.disc[0].dots=3;
  await w._finish();
  assert.equal(a.lastUpdate['system.clan'],clan);
  assert.deepEqual(names(a),[...expected].sort());
  assert.deepEqual(a.items.map(i=>i.system.level),[3,0,0]);
  assert.equal(a.lastUpdate['system.attributes.appearance'],clan==='Harbingers of Skulls'?0:1);
  w.destroy();
});
test('Zero Appearance keeps the 7/5/3 budget and cannot consume freebies',()=>{
  const w=wizard(actor());w._setClan('Toreador');w.d.attr.appearance=4;w.d.fb['attr.appearance']=1;
  w._setClan('Harbingers of Skulls');w.step=1;
  w.d.attrPri={physical:3,social:7,mental:5};
  Object.assign(w.d.attr,{charisma:5,manipulation:4,strength:4,wits:5,intelligence:2});
  const social=w._attrGroups().find(g=>g.key==='social');
  assert.equal(social.remaining,0);
  assert.equal(social.traits.at(-1).value,0);
  assert.equal(w._validate(),null);
  assert.equal(w._freebiesLeft(),15);
  assert.equal(w._canBumpFb('attr.appearance'),false);
  w._setClan('Gangrel');
  assert.equal(w._canBumpFb('attr.appearance'),true);
  assert.equal(w._attrGroups()[1].traits.at(-1).value,1);
  w.destroy();
});
test('Derived data clamps only affected clans, including saved Russian names',()=>{
  for(const clan of ['Nosferatu','Предвестники Черепов','Harbingers of Skulls','Носферату','City Gangrel','Lasombra']){
    const sys={clan,attributes:{appearance:4},health:{levels:{}}};
    VampireData.prototype.prepareDerivedData.call(sys);
    assert.equal(sys.attributes.appearance,['City Gangrel','Lasombra'].includes(clan)?4:0);
  }
  assert.equal(hasZeroAppearance(null),false);
});
test('Two fast switches serialize across async writes and keep shared dots and Koldunic Sorcery',async()=>{
  const a=actor();await addClanDisciplines(a,'Tzimisce');
  a.items[1].system.level=4;
  a.items.push({id:'extra',name:'Колдовство колдунов',type:'discipline',system:{level:2}});
  const first=syncClanDisciplines(a,'Tzimisce','Old Clan Tzimisce');
  const second=syncClanDisciplines(a,'Old Clan Tzimisce','Harbingers of Skulls');
  await Promise.all([first,second]);
  assert.deepEqual(names(a),['Auspex','Fortitude','Koldunic Sorcery','Necromancy']);
  assert.equal(a.items.find(i=>i.name==='Auspex').system.level,4);
  assert.equal(a.items.find(i=>i.id==='extra').system.level,2);
});
test('A failed import retains old disciplines, then permits a retry',async t=>{
  const a=actor();await addClanDisciplines(a,'Tzimisce');
  const create=a.createEmbeddedDocuments;
  t.mock.method(console,'error',()=>{});
  a.createEmbeddedDocuments=async()=>{throw new Error('test failure')};
  await syncClanDisciplines(a,'Tzimisce','Old Clan Tzimisce');
  assert.deepEqual(names(a),['Animalism','Auspex','Vicissitude']);
  a.createEmbeddedDocuments=create;
  await syncClanDisciplines(a,'Tzimisce','Old Clan Tzimisce');
  assert.deepEqual(names(a),['Animalism','Auspex','Dominate']);
});
test('Duplicate imports do not reread the pack or add extra items',async()=>{
  const a=actor();let reads=0;
  game.packs.set('vtm-v20.disciplines',{async getIndex(){reads++;return []}});
  try{
    await Promise.all([addClanDisciplines(a,'Городские Гангрелы'),addClanDisciplines(a,'City Gangrel')]);
    assert.equal(reads,1);
    assert.equal(a.items.length,3);
  }finally{game.packs.clear()}
});
test('Russian alias change and skipped update do not invoke clan rebuild',async()=>{
  const a=actor();const options={};
  hooks.preUpdateActor[0](a,{'system.clan':'Новые Цимисхи'},options,'u');
  await hooks.updateActor[0](a,{'system.clan':'Новые Цимисхи'},options,'u');
  await hooks.updateActor[0](a,{system:{clan:'City Gangrel'}},{...options,vtmSkipClanAuto:true},'u');
  assert.equal(a.items.length,0);
});
test('Glossary honors whole terms, word boundaries and late registrations',()=>{
  assert.equal(translateText('Three-Round Burst'),'Короткая очередь');
  assert.equal(translateText('Strengthened + Strength'),'Strengthened + Сила');
  assert.equal(translateText('Свой текст 12/15'),'Свой текст 12/15');
  assert.equal(translateText('1 Strength',{phrases:false}),'1 Strength');
  assert.equal(canonicalName('Тестовый навык'),'Тестовый навык');
  addEntries('Sample Trait|Тестовый навык');
  assert.equal(translateText('2 Sample Trait'),'2 Тестовый навык');
  assert.equal(canonicalName('Тестовый навык'),'Sample Trait');
});
