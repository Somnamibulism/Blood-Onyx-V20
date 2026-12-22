import test from 'node:test';
import assert from 'node:assert/strict';

const callbacks = {};
let serial=0;
globalThis.Hooks = {on:(key,fn)=>(callbacks[key]??=[]).push(fn), once:(key,fn)=>(callbacks[key]??=[]).push(fn)};
class Base {}
class Field {constructor(...args) {this.args=args;}}
globalThis.foundry = {utils:{deepClone:structuredClone,randomID:()=> String(++serial)},data:{fields:new Proxy({},{get:()=>Field})},abstract:{TypeDataModel:Base},applications:{api:{ApplicationV2:Base,HandlebarsApplicationMixin:x=>x},sheets:{ActorSheetV2:Base,ItemSheetV2:Base}}};
const warnings=[];
globalThis.ui={notifications:{warn:x=>warnings.push(x),info:()=>{},error:()=>{}}};
globalThis.CONST={CHAT_MESSAGE_STYLES:{OTHER:0}};
globalThis.ChatMessage={create:async x=>x,getSpeaker:()=>({})};
globalThis.game={user:{id:'qa',isGM:false},userId:'qa',settings:{get:()=> 'raw'},users:{activeGM:{id:'gm'},filter:()=>[]},vtm:{},socket:{emit:()=>{}},combats:new Map()};
const {VampireSheet}=await import('../module/vampire-sheet.mjs');
const {roundEndActions,isPhysicalAction,initiativeValues}=await import('../module/action-economy.mjs');
const {effectiveTraitValue}=await import('../module/discipline-effects.mjs');
const {registerInitiativeHooks,rerollAllInitiative,pendingDeferred,advanceResolution}=await import('../module/initiative.mjs');
const {rollDicePool}=await import('../module/dice.mjs');

function flags(initial={}) {
 return {flags:structuredClone(initial),getFlag(ns,k){return this.flags[k];},async setFlag(ns,k,v){this.flags[k]=structuredClone(v);},async unsetFlag(ns,k){delete this.flags[k];}};
}
function actor({cel=0,wounds=0,extraFlags={},items=[]}={}) {
 const list=[...items,...(cel?[{type:'discipline',name:'Стремительность',system:{level:cel}}]:[])];
 list.get=id=>list.find(x=>x.id===id);
 const id=String(++serial);
 const a={...flags(extraFlags),id,uuid:`Actor.${id}`,isOwner:true,testUserPermission:()=>true,name:'QA',type:'vampire',items:list,system:{attributes:{strength:3,dexterity:3,stamina:3,wits:2},abilities:{firearms:5,brawl:3,athletics:3,melee:3},blood:{value:10},woundPenalty:wounds},async update(data){if ('system.blood.value' in data)this.system.blood.value=data['system.blood.value'];for(const[k,v]of Object.entries(data))if(k.startsWith('flags.vtm-v20.'))this.flags[k.slice(14)]=v;}};
 game.actors ||= new Map(); game.actors.set(id,a); return a;
}
function cb(id,a,initial={}) {return {...flags(initial),id,name:id,actor:a,initiative:15,defeated:false};}
function combat(combatants,initial={}) {
 const entries=[...combatants];entries.get=id=>entries.find(c=>c.id===id);entries.contents=entries;
 return {...flags(initial),id:'encounter',round:1,started:true,combatants:entries,turns:entries,async update(data){for(const [k,v]of Object.entries(data)){if(k.startsWith('flags.vtm-v20.'))this.flags[k.slice(14)]=v;else this[k]=v;}},async updateEmbeddedDocuments(type,updates){for(const data of updates){const c=entries.get(data._id);for(const[k,v]of Object.entries(data)){if(k.startsWith('flags.vtm-v20.'))c.flags[k.slice(14)]=v;else c[k]=v;}}}};
}
function sheet(a=actor()) {
 const s=new VampireSheet();s.document=a;s.render=()=>{};s.element={querySelector:()=>null};s._saveAllocations=()=>{};s._endDeclaration=()=>{};
 const c=cb('c',a);const encounter=combat([c],{currentDeclarer:'c',currentResolver:'c'});
 s._declCombat=encounter;s._declCombatant=c;s._resCombat=encounter;s._resCombatant=c;
 return s;
}
async function declare(s,actions){s._declActions=actions;await VampireSheet.DEFAULT_OPTIONS.actions.declConfirm.call(s);return s._declCombatant.getFlag('vtm-v20','declaration');}

test('ordinary attack + attack splits the minimum pool and parks the second action',async()=>{
 const s=sheet();const d=await declare(s,[{attackId:'unarmed',alloc:3},{attackId:'kick',alloc:3}]);
 assert.equal(d.totalPool,6);assert.deepEqual(s._declCombatant.flags.deferred,[{idx:1,init:-985,pass:0}]);
});
test('attack + dodge reserves defense reactively without parking it',async()=>{
 const s=sheet();const d=await declare(s,[{attackId:'unarmed',alloc:3},{defense:'dodge',alloc:3}]);
 assert.equal(d.totalPool,6);assert.deepEqual(s._declCombatant.flags.deferred,[]);
});
test('defense as regular action parks a subsequent Celerity attack',async()=>{
 const s=sheet(actor({cel:2,extraFlags:{celerityRawActions:1}}));
 const d=await declare(s,[{defense:'dodge',alloc:1},{attackId:'unarmed',alloc:1}]);
 assert.equal(d.actions[0].alloc,7);assert.equal(d.actions[1].alloc,7);assert.equal(d.totalPool,14);
 assert.equal(s._declCombatant.flags.deferred[0].idx,1);
});
test('Celerity grants full pools while reducing passive Dexterity by purchased dots',async()=>{
 const a=actor({cel:3,extraFlags:{celerityRawActions:2}});const s=sheet(a);
 const d=await declare(s,[{attackId:'unarmed',alloc:1},{attackId:'kick',alloc:1},{attackId:'unarmed',alloc:1}]);
 assert.equal(effectiveTraitValue(a,'attributes.dexterity'),4);assert.deepEqual(d.actions.map(a=>a.alloc),[7,7,7]);
 assert.equal(d.celerityRaw,2);assert.equal(s._declCombatant.flags.deferred.length,2);
});
test('Celerity cannot declare more actions than were purchased',async()=>{
 const s=sheet(actor({cel:1,extraFlags:{celerityRawActions:1}}));
 assert.equal(await declare(s,Array.from({length:3},()=>({attackId:'unarmed',alloc:1}))),undefined);
});
test('Celerity rejects a mental extra action without committing the declaration',async()=>{
 const s=sheet(actor({cel:1,extraFlags:{celerityRawActions:1}}));
 assert.equal(await declare(s,[{attackId:'unarmed'},{pool:5,traits:['attributes.manipulation','abilities.empathy']}]),undefined);
});
test('a mental regular action followed by a physical Celerity action is allowed',async()=>{
 const s=sheet(actor({cel:1,extraFlags:{celerityRawActions:1}}));
 const d=await declare(s,[{pool:5,traits:['attributes.manipulation','abilities.empathy']},{attackId:'unarmed'}]);
 assert.equal(d.actions[0].alloc,5);assert.equal(d.actions[1].alloc,6);
});
test('reflexive healing does not consume an ordinary action slot',()=>{
 assert.deepEqual(roundEndActions([{heal:1},{attackId:'unarmed'},{heal:1},{attackId:'kick'}],12),[{idx:3,init:-988,pass:0}]);
});
test('physical classifier rejects unknown and mental discipline activations',()=>{
 for(const a of [{text:'Dominate'},{attackId:'horrid-reality'},{attackId:'taste-of-death'},{attackId:'abyss-tentacle-constrict'}])assert.equal(isPhysicalAction(a),false);
 for(const a of [{defense:'dodge'},{reload:true},{source:'jump'},{traits:['attributes.strength','abilities.athletics']}])assert.equal(isPhysicalAction(a),true);
});
test('captured roll wounds are applied once in mixed declarations',async()=>{
 const s=sheet(actor({wounds:-2}));
 const d=await declare(s,[{pool:4,capturedWoundPenalty:-2,traits:['attributes.dexterity','abilities.brawl'],alloc:2},{attackId:'unarmed',alloc:2}]);
 assert.equal(d.totalPool,4);
});
test('captured Celerity rolls recompute current wounds instead of freezing old wounds',async()=>{
 const s=sheet(actor({cel:1,wounds:-2,extraFlags:{celerityRawActions:1}}));
 const d=await declare(s,[{pool:5,capturedWoundPenalty:-1,traits:['attributes.strength','abilities.brawl']},{attackId:'unarmed'}]);
 assert.deepEqual(d.actions.map(a=>a.alloc),[4,4]);
 s.document.system.woundPenalty=-4;await s._rawRecomputeAllocs(s._resCombatant);
 assert.deepEqual(s._resCombatant.flags.declaration.actions.map(a=>a.alloc),[2,2]);
});
test('declarations cannot overspend ordinary dice budget',async()=>{
 const s=sheet();assert.equal(await declare(s,[{attackId:'unarmed',alloc:4},{attackId:'kick',alloc:4}]),undefined);
});
test('zero wound-reduced pool remains zero without a free action die',async()=>{
 const s=sheet(actor({wounds:-8}));const d=await declare(s,[{attackId:'unarmed',alloc:0}]);assert.equal(d.totalPool,0);
 assert.equal(s._attackMaxPool({attackId:'unarmed'}),0);
});
test('standalone multi-shot action uses the actual weapon pool and spends one round per shot',async()=>{
 const s=sheet();s._declCombat=null;s._resCombat=null;s._attacks=[{id:'pistol',skill:'abilities.firearms',isRanged:true}];
 const rolled=[],spent=[];game.vtm.rollAttack=async(a,atk,opts)=>{rolled.push(opts.poolOverride);return {};};
 s._spendAttackAmmo=async(atk,opts)=>{if(!opts.dryRun)spent.push(opts.count);return true;};s._clearAimingAfterShot=async()=>{};
 await s._multipleRangedShots(s._attacks[0],3);assert.deepEqual(rolled,[3,3,2]);assert.deepEqual(spent,[1,1,1]);
});
test('weapon and bite declaration pools preserve their accuracy modifiers',()=>{
 const s=sheet();s._attacks=[{id:'bite',skill:'abilities.brawl',accuracyMod:1},{id:'throw',poolTraits:['attributes.strength','abilities.brawl'],accuracyMod:-1}];
 assert.equal(s._attackMaxPool({attackId:'bite'}),7);assert.equal(s._attackMaxPool({attackId:'throw'}),5);
});
test('initiative uses passive Celerity, blood boosts and wounds in its tiebreaker',()=>{
 const a=actor({cel:3,wounds:-2,extraFlags:{celerityRawActions:1,bloodBuffs:{dexterity:2}}});
 assert.equal(initiativeValues(a).rating,7);
});
test('automatic initiative reroll retains passive Celerity',async t=>{
 t.mock.method(Math,'random',()=>0.5);const c=cb('fast',actor({cel:3}));const encounter=combat([c]);
 await rerollAllInitiative(encounter);assert.equal(c.initiative,14);assert.equal(c.flags.initRating,8);
});
test('round cleanup does not write documents from a player client',async()=>{
 registerInitiativeHooks();const a=actor({extraFlags:{celerityRawActions:2}});const encounter=combat([cb('x',a)]);
 await callbacks.updateCombat[0](encounter,{round:2});assert.equal(a.flags.celerityRawActions,2);
});
test('round reroll waits for resource reset before calculating initiative',async t=>{
 t.mock.method(Math,'random',()=>0.5);game.user={id:'gm',isGM:true};
 try {const a=actor({cel:3,extraFlags:{celerityRawActions:3}});const c=cb('fast',a);const encounter=combat([c]);
 const reset=callbacks.updateCombat[0](encounter,{round:2});await rerollAllInitiative(encounter);await reset;
 assert.equal(a.flags.celerityRawActions,undefined);assert.equal(c.initiative,14);assert.equal(c.flags.initPatched,true);
 } finally {game.user={id:'qa',isGM:false};}
});
test('two fast characters interleave their end-of-round actions by pass',()=>{
 const a=cb('a',actor(),{deferred:[{idx:1,init:-980,pass:0},{idx:2,init:-980,pass:1}]});
 const b=cb('b',actor(),{deferred:[{idx:1,init:-990,pass:0},{idx:2,init:-990,pass:1}]});
 assert.deepEqual(pendingDeferred(combat([a,b])).map(e=>`${e.combatant.id}${e.idx}`),['a1','b1','a2','b2']);
});
test('aborted, zero-allocation and already-executed deferred actions cannot stall the round',()=>{
 const a=cb('a',actor(),{declaration:{actions:[{aborted:true},{alloc:0},{alloc:2}]},deferred:[{idx:0,init:-980},{idx:1,init:-980},{idx:2,init:-980}],actSpent:{2:2}});
 assert.deepEqual(pendingDeferred(combat([a])),[]);
});
test('a real next combatant acts before deferred extra attacks',async()=>{
 const a=cb('a',actor(),{resolved:true,deferred:[{idx:1,init:-980,pass:0}]});
 const b=cb('b',actor());let prompted=0;b.actor.sheet={startResolution:()=>{prompted++;}};
 const encounter=combat([a,b],{currentResolver:'a'});await advanceResolution(encounter);
 assert.equal(encounter.flags.currentResolver,'b');assert.equal(encounter.flags.deferredResolver,null);assert.equal(prompted,1);
});
test('last regular turn advances to the first pending extra action',async()=>{
 const a=cb('a',actor(),{resolved:true,deferred:[{idx:1,init:-980,pass:0}]});let prompted=0;
 a.actor.sheet={startDeferredResolution:()=>{prompted++;}};
 const encounter=combat([a],{currentResolver:'a'});await advanceResolution(encounter);
 assert.equal(encounter.flags.deferredResolver.idx,1);assert.equal(prompted,1);
});
test('a parked extra action cannot execute during the main turn',async()=>{
 const s=sheet();const d=await declare(s,[{pool:6,alloc:3},{pool:6,alloc:3}]);s._declCombatant.flags.deferred=[{idx:1,init:-985}];
 let rolls=0;game.vtm.rollDicePool=async()=>{rolls++;return {};};await s._executeResActionInner(1);
 assert.equal(rolls,0);assert.equal(s._resExecuted.size,0);
});
test('zero allocation cannot become a one-die custom action',async()=>{
 const s=sheet();s._resCombatant.flags.declaration={actions:[{pool:4,alloc:0},{pool:4,alloc:4}],totalPool:4};
 let rolls=0;game.vtm.rollDicePool=async()=>{rolls++;return {};};await s._executeResActionInner(0);
 assert.equal(rolls,0);assert.equal(s._resExecuted.size,0);
});
test('reloading a sheet cannot execute a persisted action a second time',async()=>{
 const s=sheet();s._resCombatant.flags.declaration={actions:[{pool:4,alloc:4}],totalPool:4};s._resCombatant.flags.actSpent={0:4};
 let rolls=0;game.vtm.rollDicePool=async()=>{rolls++;return {};};await s._executeResActionInner(0);assert.equal(rolls,0);
});
test('double click cannot execute two asynchronous actions concurrently',async()=>{
 const s=sheet();let release;const pending=new Promise(r=>release=r);let executions=0;
 s._executeResActionInner=async()=>{executions++;await pending;};
 const first=s._executeResAction(0);await s._executeResAction(0);release();await first;assert.equal(executions,1);
});
test('cancelled custom roll does not consume the declared action',async()=>{
 const s=sheet();s._resCombatant.flags.declaration={actions:[{pool:4,alloc:4}],totalPool:4};
 game.vtm.rollDicePool=async()=>null;await s._executeResActionInner(0);assert.equal(s._resExecuted.size,0);
});
test('generic override rolls with zero dice stop before spending resources',async()=>{
 let called=false;const result=await rollDicePool(actor(),{poolOverride:0,beforeRoll:()=>{called=true;return true;}});
 assert.equal(result,null);assert.equal(called,false);
});
test('resolution panel explains why ordinary extra actions wait for round end',async()=>{
 const s=sheet();await declare(s,[{pool:6,alloc:3,text:'first'},{pool:6,alloc:3,text:'second'}]);
 const html=s._buildResolutionPanel();assert.match(html,/конец раунда/);assert.match(html,/disabled title="В конце раунда"/);
});

test('captured Willpower action remains immune to wound penalties',async()=>{
 const s=sheet(actor({wounds:-4}));const d=await declare(s,[{pool:6,capturedWoundPenalty:0,traits:['willpower']}]);assert.equal(d.totalPool,6);
});

test('capturing a discipline retains its stable item and power reference',()=>{
 game.users.activeGM=null;
 const s=sheet();VampireSheet.DEFAULT_OPTIONS.actions.declAddAction.call(s);
 game.vtm._captureAction({pool:5,woundPenalty:-1,traits:['attributes.manipulation','abilities.occult'],powerRef:{itemId:'discipline',key:'lvl2'},label:'Power'});
 assert.deepEqual(s._declActions[0].powerRef,{itemId:'discipline',key:'lvl2'});assert.equal(s._declActions[0].capturedWoundPenalty,-1);
});

test('a declared discipline executes its real cost and effect procedure with allocated dice',async()=>{
 globalThis.canvas={ready:false};foundry.utils.escapeHTML=String;
 const item={id:'power',type:'discipline',name:'QA Power',system:{level:1,powers:{lvl1:{name:'Activation',primary:'attributes.strength',secondary:'abilities.brawl',difficulty:6,cost:'1 blood'}}}};
 const a=actor({items:[item]});const s=sheet(a);a.sheet=s;s.rendered=true;s._playHealAnimation=()=>{};
 s._resCombatant.flags.declaration={actions:[{pool:3,alloc:3,powerRef:{itemId:'power',key:'lvl1'}}],totalPool:3};
 let received;
 globalThis.Dialog=class {constructor(data){this.data=data;}render(){this.data.buttons.yes.callback();return this;}};
 game.vtm.rollDicePool=async(actor,opts)=>{received=opts.poolOverride;assert.equal(await opts.beforeRoll(),true);return{total:1,outcome:'success',dice:[{value:7}],difficulty:6};};
 await s._executeResActionInner(0);assert.equal(received,3);assert.equal(a.system.blood.value,9);assert.equal(s._resExecuted.has(0),true);
});

test('missing declared discipline cannot become a free generic roll',async()=>{
 const s=sheet();s._resCombatant.flags.declaration={actions:[{pool:3,powerRef:{itemId:'deleted',key:'lvl1'}}],totalPool:3};
 let calls=0;game.vtm.rollDicePool=async()=>{calls++;};await s._executeResActionInner(0);assert.equal(calls,0);assert.equal(s._resExecuted.size,0);
});

test('cost confirmation rechecks resources changed while the dialog was open',async()=>{
 const {confirmAndSpend}=await import('../module/item-sheet.mjs');const a=actor();
 globalThis.Dialog=class {constructor(data){this.data=data;}render(){a.system.blood.value=0;this.data.buttons.yes.callback();return this;}};
 assert.equal(await confirmAndSpend(a,'1 blood','test'),false);assert.equal(a.system.blood.value,0);
});

test('a discipline cannot spend beyond the remaining generation budget',async()=>{
 const {confirmAndSpend}=await import('../module/item-sheet.mjs');const a=actor({extraFlags:{bloodLedger:{version:1,revision:1,scopes:{'encounter:1':{round:1,spent:1}},freeReceipts:{}}}});game.user.isGM=true;game.combat=combat([cb('x',a)]);
 globalThis.Dialog=class {constructor(data){this.data=data;}render(){this.data.buttons.yes.callback();return this;}};
 try {assert.equal(await confirmAndSpend(a,'1 blood','test'),false);assert.equal(a.system.blood.value,10);}finally {game.combat=null;}
});

test('successful discipline costs debit both blood and the round budget',async()=>{
 const {confirmAndSpend}=await import('../module/item-sheet.mjs');const a=actor();a.sheet={rendered:true,_playHealAnimation:()=>{}};game.user.isGM=true;game.combat=combat([cb('x',a)]);
 globalThis.Dialog=class {constructor(data){this.data=data;}render(){this.data.buttons.yes.callback();return this;}};
 try {assert.equal(await confirmAndSpend(a,'1 blood','test'),true);assert.equal(a.system.blood.value,9);assert.equal(a.flags.bloodLedger.scopes['encounter:1'].spent,1);}finally {game.combat=null;}
});

test('quick powers also share the remaining generation budget',async()=>{
 const {useQuickPower}=await import('../module/quick-combat-powers.mjs');const a=actor({items:[{type:'discipline',name:'Protean',system:{level:2}}]});a.flags.bloodLedger={version:1,revision:1,scopes:{'encounter:1':{round:1,spent:1}},freeReceipts:{}};game.user.isGM=true;game.combat=combat([cb('x',a)]);
 try {assert.equal(await useQuickPower(a,'protean:lvl2'),false);assert.equal(a.system.blood.value,10);}finally {game.combat=null;}
});

test('notification localization waits for ready when init has no notification UI',async()=>{
 await import('../module/ru/ui.mjs');const previous=globalThis.ui;globalThis.ui={};const before=callbacks.ready?.length||0;
 try {assert.doesNotThrow(()=>callbacks.init.at(-1)());assert.equal(callbacks.ready.length,before+1);globalThis.ui=previous;assert.doesNotThrow(()=>callbacks.ready.at(-1)());}finally {globalThis.ui=previous;}
});

test('rerolling initiative twice in the same round still applies bonuses once',()=>{
 game.user={id:'gm',isGM:true};const a=actor({cel:2,wounds:-1});const updates=[];
 const c={actor:a,getFlag:()=>true,update:data=>updates.push(data)};
 try {callbacks.updateCombatant[0](c,{initiative:10});assert.equal(updates[0].initiative,11);
 callbacks.updateCombatant[0](c,{initiative:11,flags:{'vtm-v20':{initPatched:true}}});assert.equal(updates.length,1);
 }finally{game.user={id:'qa',isGM:false};}
});

test('real sheet blood buffs use the durable budget after reopening the sheet',async()=>{
 game.users.activeGM=null;game.user={id:'qa',isGM:true};const a=actor();const s=sheet(a);game.combat=s._declCombat;
 try {await s._bloodBuffAdd('strength');assert.equal(a.system.blood.value,9);assert.equal(a.flags.bloodBuffs.strength,1);
 const reopened=sheet(a);assert.equal(reopened._resBloodSpent,1);assert.equal(reopened._bloodBudgetLeft(),0);
 await reopened._bloodBuffAdd('dexterity');assert.equal(a.system.blood.value,9);assert.equal(a.flags.bloodBuffs.dexterity,undefined);
 reopened._declCombat=null;reopened.startDeclaration(game.combat,s._declCombatant);assert.equal(reopened._resBloodSpent,1);
 }finally{game.combat=null;}
});

test('resource panel displays persisted spending and exempt Celerity separately',()=>{
 const a=actor({extraFlags:{bloodLedger:{version:1,revision:1,scopes:{'encounter:1':{round:1,spent:1,exemptSpent:2}},freeReceipts:{}}}});
 const s=sheet(a);game.combat=s._declCombat;s._bloodBudgetPanel={isConnected:true,classList:{add(){},remove(){}},innerHTML:''};
 try{s._syncBloodBudgetPanel();assert.match(s._bloodBudgetPanel.innerHTML,/0 доступно/);assert.match(s._bloodBudgetPanel.innerHTML,/Стремительность вне лимита: 2/);assert.doesNotMatch(s._bloodBudgetPanel.innerHTML,/Infinity/);}finally{game.combat=null;}
});

test('combatant reservation and round changes refresh an open resource sheet',async()=>{
 const {registerBloodLedger}=await import('../module/blood-ledger.mjs');game.socket.on=()=>{};registerBloodLedger();
 let renders=0;const a=actor();a.sheet={rendered:true,render:()=>renders++};
 callbacks.updateCombatant.at(-1)({actor:a});callbacks.updateCombat.at(-1)(combat([cb('x',a)]),{round:2});assert.equal(renders,2);
});
