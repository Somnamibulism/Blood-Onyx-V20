import test from 'node:test';
import assert from 'node:assert/strict';
import {createBloodLedgerClient} from '../module/blood-ledger.mjs';

const copy=structuredClone;
function assign(doc,changes) {
  for(const [path,value]of Object.entries(changes)){
    const keys=path.split('.');let at=doc;
    for(const key of keys.slice(0,-1))at=at[key] ||= {};
    const key=keys.at(-1);if(key.startsWith('-='))delete at[key.slice(2)];else at[key]=copy(value);
  }
}
function fixture({limit=2,blood=10,wp=5,round=1,synthetic=false,delayBroadcast=false}={}) {
  const uuid=synthetic?'Scene.s.Token.t.Actor.a':'Actor.a';
  const users=[{id:'gm',isGM:true,active:true},{id:'a',isGM:false,active:true},{id:'b',isGM:false,active:true}];
  const data={uuid,id:'a',name:'QA',type:'vampire',flags:{},items:[{type:'discipline',name:'Celerity',system:{level:3}},{type:'discipline',name:'Potence',system:{level:2}}],
    system:{blood:{value:blood,max:20},bloodPerTurn:limit,willpower:{value:wp,max:5},attributes:{strength:3,dexterity:3,stamina:3},traitMax:5,
      health:{extra:[],levels:{bruised:2,hurt:1,injured:0,wounded:0,mauled:0,crippled:0,incapacitated:0}}}};
  const world={data,writes:0,fail:false,round,combatId:'combat',started:true,gm:'gm',phase:'declaration',actSpent:{},actions:[],pause:null,delayBroadcast,dropReplies:false};
  const endpoints=[],views=[],broadcasts=[];
  function view() {
    const doc=copy(world.data);doc.isOwner=true;
    doc.getFlag=(ns,key)=>doc.flags[ns]?.[key];
    doc.testUserPermission=user=>['gm','a','b'].includes(user.id);
    doc.update=async changes=>{
      if(world.pause)await world.pause;
      if(world.fail)throw new Error('disk error');
      world.lastChanges=copy(changes);assign(world.data,changes);world.writes++;
      for(const replica of views){const apply=()=>assign(replica,changes);if(world.delayBroadcast && replica!==doc)broadcasts.push(apply);else apply();}
    };
    views.push(doc);return doc;
  }
  const authoritative=view();
  let serial=0;
  function runtime(userId='gm',{timers}={}) {
    const doc=userId==='gm'?authoritative:view();
    const group={contents:users,get:id=>users.find(u=>u.id===id),get activeGM(){return users.find(u=>u.id===world.gm && u.active);}};
    const cb={id:'cb',actor:doc,getFlag:(ns,key)=>key==='declaration'?{actions:world.actions}:key==='actSpent'?world.actSpent:null};
    // A real declaration is absent until confirmed, independently of planned actions.
    cb.getFlag=(ns,key)=>key==='declaration'?(world.actions.length?{actions:world.actions}:null):key==='actSpent'?world.actSpent:null;
    const combat={get id(){return world.combatId;},get round(){return world.round;},get started(){return world.started;},combatants:{contents:[cb]},getFlag:()=>world.phase};
    const endpoint={active:true,handler:null};endpoints.push(endpoint);
    const game={user:users.find(u=>u.id===userId),users:group,combat,combats:{contents:[combat]},socket:{on:(channel,fn)=>endpoint.handler=fn,emit:(channel,payload)=>{
      if(world.dropReplies && payload.action==='bloodLedgerResult')return;
      for(const other of endpoints)if(other.active && other.handler)queueMicrotask(()=>other.handler(copy(payload)));
    }}};
    const service=createBloodLedgerClient({getGame:()=>game,resolveActor:async id=>id===uuid?authoritative:null,randomID:()=>String(++serial),
      ...(timers?{schedule:fn=>{timers.push(fn);return fn;},cancel:()=>{}}:{})});
    service.bind();return {doc,game,service,endpoint,cb,combat};
  }
  const gm=runtime('gm');
  const player=runtime('a'),other=runtime('b');
  return {world,gm,player,other,authoritative,users,runtime,flush:()=>broadcasts.splice(0).forEach(fn=>fn()),uuid};
}
const spend=(client,amount=1,extra={},options)=>client.service.request(client.doc,{kind:'spend',amount,...extra},options);

test('one transaction persists blood and round receipt in the same actor update',async()=>{
 const f=fixture();assert.equal((await spend(f.player)).ok,true);assert.equal(f.world.writes,1);
 assert.equal(f.world.data.system.blood.value,9);assert.equal(f.world.data.flags['vtm-v20'].bloodLedger.scopes['combat:1'].spent,1);
});
test('page reload reads the spent budget from serialized actor flags',async()=>{
 const f=fixture({limit:1});await spend(f.player);const reloaded=f.runtime('a');assert.equal(reloaded.service.state(reloaded.doc).left,0);
 assert.equal((await spend(reloaded)).ok,false);assert.equal(f.world.data.system.blood.value,9);
});
test('second player sees the same spent round budget',async()=>{
 const f=fixture({limit:1});await spend(f.player);assert.equal(f.other.service.state(f.other.doc).spent,1);assert.equal((await spend(f.other)).ok,false);
});
test('two simultaneous clients cannot spend the same last generation point',async()=>{
 const f=fixture({limit:1});const results=await Promise.all([spend(f.player),spend(f.other)]);
 assert.equal(results.filter(r=>r.ok).length,1);assert.equal(f.world.writes,1);assert.equal(f.world.data.system.blood.value,9);
});
test('concurrent valid requests accumulate rather than overwrite blood and ledger',async()=>{
 const f=fixture({limit:3});const results=await Promise.all([spend(f.player),spend(f.other),spend(f.gm)]);
 assert.ok(results.every(r=>r.ok));assert.equal(f.world.data.system.blood.value,7);assert.equal(f.gm.service.state(f.gm.doc).spent,3);
});
test('replayed request ID debits once even after authority runtime restart',async()=>{
 const f=fixture();const first=await spend(f.player,1,{}, {requestId:'same'});f.gm.endpoint.active=false;const replacement=f.runtime('gm');
 const replay=await spend(f.other,1,{}, {requestId:'same'});assert.equal(replay.ok,true);assert.equal(replay.blood,first.blood);assert.equal(f.world.writes,1);
 assert.equal(replacement.service.state(replacement.doc).spent,1);
});
test('reusing an operation ID with another amount is rejected',async()=>{
 const f=fixture();await spend(f.player,1,{}, {requestId:'same'});assert.equal((await spend(f.other,2,{}, {requestId:'same'})).ok,false);assert.equal(f.world.writes,1);
});
test('duplicate packets arriving concurrently remain idempotent',async()=>{
 const f=fixture();const results=await Promise.all([spend(f.player,1,{}, {requestId:'dup'}),spend(f.other,1,{}, {requestId:'dup'})]);
 assert.ok(results.every(r=>r.ok));assert.equal(f.world.writes,1);
});
test('same client may await the same in-flight request twice',async()=>{
 const f=fixture();const both=await Promise.all([spend(f.player,1,{}, {requestId:'dup'}),spend(f.player,1,{}, {requestId:'dup'})]);assert.ok(both.every(r=>r.ok));assert.equal(f.world.writes,1);
});
test('new round has a fresh budget without deleting the old round history',async()=>{
 const f=fixture({limit:1});await spend(f.player);f.world.round=2;assert.equal(f.player.service.state(f.player.doc).left,1);
 await spend(f.player);assert.equal(f.world.data.system.blood.value,8);assert.equal(Object.keys(f.world.data.flags['vtm-v20'].bloodLedger.scopes).length,2);
});
test('GM round rollback restores the old spent value instead of refilling it',async()=>{
 const f=fixture({limit:1});await spend(f.player);f.world.round=2;await spend(f.player);f.world.round=1;
 assert.equal(f.other.service.state(f.other.doc).left,0);assert.equal((await spend(f.other)).ok,false);
});
test('a different combat with round one does not inherit the previous combat budget',async()=>{
 const f=fixture({limit:1});await spend(f.player);f.world.combatId='new-combat';assert.equal(f.player.service.state(f.player.doc).left,1);assert.equal((await spend(f.player)).ok,true);
});
test('stale queued requests are rejected when the round advances',async()=>{
 const f=fixture();let release;f.world.pause=new Promise(r=>release=r);const first=spend(f.player);await new Promise(r=>setImmediate(r));
 const second=spend(f.other);await new Promise(r=>setImmediate(r));f.world.round=2;release();await first;
 assert.equal((await second).ok,false);assert.equal(f.world.writes,1);
});
test('stale missing-combat context cannot bypass the server generation limit',async()=>{
 const f=fixture();const req={actorUuid:f.uuid,userId:'a',requestId:'fake-free',combatId:null,round:null,operation:{kind:'spend',amount:3}};
 assert.equal((await f.gm.service.handle(req)).ok,false);assert.equal(f.world.writes,0);
});
test('blood gained back during a round does not refund its spending limit',async()=>{
 const f=fixture({limit:1});await spend(f.player);await spend(f.other,1,{kind:'restore'});assert.equal(f.world.data.system.blood.value,10);
 assert.equal(f.player.service.state(f.player.doc).left,0);assert.equal((await spend(f.player)).ok,false);
});
test('RAW Celerity is tracked separately without eating normal generation budget',async()=>{
 const f=fixture({limit:1});assert.equal((await spend(f.player,2,{kind:'celerityRaw'})).ok,true);assert.equal(f.player.service.state(f.player.doc).exemptSpent,2);
 assert.equal(f.player.service.state(f.player.doc).left,1);assert.equal((await spend(f.player)).ok,true);assert.equal(f.world.data.system.blood.value,7);
});
test('Celerity cannot be bought twice through simultaneous requests',async()=>{
 const f=fixture();const results=await Promise.all([spend(f.player,2,{kind:'celerityRaw'}),spend(f.other,2,{kind:'celerityRaw'})]);assert.equal(results.filter(r=>r.ok).length,1);
});
test('Celerity cannot exceed learned dots or be purchased in resolution',async()=>{
 const f=fixture();assert.equal((await spend(f.player,4,{kind:'celerityRaw'})).ok,false);f.world.phase='resolution';assert.equal((await spend(f.player,1,{kind:'celerityRaw'})).ok,false);
});
test('pending declared healing reserves the shared budget on all clients',async()=>{
 const f=fixture({limit:2});f.world.actions=[{heal:2}];assert.equal(f.other.service.budget(f.other.doc),0);assert.equal((await spend(f.other)).ok,false);
 const healed=await spend(f.player,2,{kind:'heal',actionIndex:0});assert.equal(healed.ok,true);assert.equal(healed.healed,2);assert.equal(healed.spent,2);
});
test('executed or aborted healing no longer reserves extra blood',async()=>{
 const f=fixture();f.world.actions=[{heal:2},{heal:2,aborted:true}];f.world.actSpent={0:0};assert.equal(f.player.service.budget(f.player.doc),2);
});
test('a replayed healing request cannot heal and pay twice',async()=>{
 const f=fixture();const one=await spend(f.player,1,{kind:'heal'}, {requestId:'heal:0'});const two=await spend(f.other,1,{kind:'heal'}, {requestId:'heal:0'});
 assert.equal(one.healed,1);assert.equal(two.healed,1);assert.equal(f.world.writes,1);assert.equal(f.world.data.system.blood.value,9);
});
test('a botched heal records actual blood loss including involuntary extra loss',async()=>{
 const f=fixture({limit:1});const r=await spend(f.player,1,{kind:'healFailure',botch:true});assert.equal(r.ok,true);assert.equal(r.paid,2);assert.equal(r.spent,2);assert.equal(f.player.service.state(f.player.doc).left,0);
});
test('botch cannot make blood negative when only the intended payment remains',async()=>{
 const f=fixture({limit:1,blood:1});const r=await spend(f.player,1,{kind:'healFailure',botch:true});assert.equal(r.paid,1);assert.equal(f.world.data.system.blood.value,0);
});
test('blood buff and its paid point are committed together',async()=>{
 const f=fixture();const r=await spend(f.player,1,{kind:'buff',attribute:'strength'});assert.equal(r.ok,true);assert.equal(f.world.writes,1);
 assert.equal(f.world.data.flags['vtm-v20'].bloodBuffs.strength,1);assert.equal(f.world.data.system.blood.value,9);
});
test('concurrent buffs merge rather than erase another client attribute change',async()=>{
 const f=fixture();await Promise.all([spend(f.player,1,{kind:'buff',attribute:'strength'}),spend(f.other,1,{kind:'buff',attribute:'dexterity'})]);
 assert.deepEqual(f.world.data.flags['vtm-v20'].bloodBuffs,{strength:1,dexterity:1});
});
test('invalid and maxed buffs never consume blood',async()=>{
 const f=fixture();assert.equal((await spend(f.player,1,{kind:'buff',attribute:'wits'})).ok,false);f.authoritative.system.attributes.strength=10;
 assert.equal((await spend(f.player,1,{kind:'buff',attribute:'strength'})).ok,false);assert.equal(f.world.writes,0);
});
test('mixed blood and WP costs cannot partially succeed',async()=>{
 const f=fixture({wp:0});assert.equal((await spend(f.player,1,{wp:1})).ok,false);assert.equal(f.world.data.system.blood.value,10);assert.equal(f.world.writes,0);
});
test('concurrent discipline costs cannot overwrite Willpower',async()=>{
 const f=fixture({wp:2});await Promise.all([spend(f.player,1,{wp:1}),spend(f.other,1,{wp:1})]);assert.equal(f.world.data.system.willpower.value,0);assert.equal(f.world.data.system.blood.value,8);
});
test('failed actor update stores neither blood loss nor a successful receipt',async()=>{
 const f=fixture();f.world.fail=true;assert.equal((await spend(f.player)).ok,false);assert.equal(f.world.data.system.blood.value,10);assert.equal(f.world.data.flags['vtm-v20'],undefined);
 f.world.fail=false;assert.equal((await spend(f.player)).ok,true);
});
test('acknowledgement supplies current budget before a delayed document broadcast',async()=>{
 const f=fixture({limit:1,delayBroadcast:true});await spend(f.player);assert.equal(f.player.doc.system.blood.value,10);
 assert.equal(f.player.service.state(f.player.doc).left,0);f.flush();assert.equal(f.player.doc.system.blood.value,9);
});
test('unlinked token actor uses its own persistent ledger, not the prototype actor',async()=>{
 const f=fixture({synthetic:true});assert.equal((await spend(f.player)).ok,true);assert.equal(f.world.data.uuid,'Scene.s.Token.t.Actor.a');assert.equal(f.player.service.state(f.player.doc).spent,1);
});
test('no active GM in combat fails safely without a local resource write',async()=>{
 const f=fixture();f.world.gm=null;f.users[0].active=false;const result=await spend(f.player);assert.equal(result.ok,false);assert.match(result.error,/ведущ/);assert.equal(f.world.writes,0);
});
test('old GM stops accepting requests after another GM becomes active',async()=>{
 const f=fixture();f.users[2].isGM=true;f.world.gm='b';const request={actorUuid:f.uuid,userId:'a',requestId:'stale-gm',combatId:'combat',round:1,operation:{amount:1}};
 assert.equal((await f.gm.service.handle(request)).ok,false);assert.equal(f.world.writes,0);
});
test('a non-owner cannot spend another actor resources',async()=>{
 const f=fixture();f.authoritative.testUserPermission=()=>false;assert.equal((await spend(f.player)).ok,false);assert.equal(f.world.writes,0);
});
test('outside-combat play remains available to the owner without a GM',async()=>{
 const f=fixture();f.world.started=false;f.world.gm=null;f.users[0].active=false;assert.equal((await spend(f.player)).ok,true);assert.equal(f.player.service.state(f.player.doc).left,Infinity);
});
test('invalid costs are rejected without writes',async()=>{
 const f=fixture();for(const n of [-1,0,1.5,NaN,101])assert.equal((await spend(f.player,n)).ok,false);assert.equal(f.world.writes,0);
});
test('lost response can be retried after reconnect without repeating a committed debit',async()=>{
 const f=fixture();const timers=[];const first=f.runtime('a',{timers});f.world.dropReplies=true;
 const pending=spend(first,1,{}, {requestId:'lost'});await new Promise(r=>setImmediate(r));timers[0]();assert.equal((await pending).ok,false);
 assert.equal(f.world.writes,1);f.world.dropReplies=false;const fresh=f.runtime('a');assert.equal((await spend(fresh,1,{}, {requestId:'lost'})).ok,true);assert.equal(f.world.writes,1);
});

test('a durable heal receipt releases its reservation even before actSpent syncs',async()=>{
 const f=fixture({limit:3});f.world.actions=[{heal:1}];await spend(f.player,1,{kind:'heal',actionIndex:0});
 assert.deepEqual(f.world.actSpent,{});assert.equal(f.other.service.budget(f.other.doc),2);
 const reloaded=f.runtime('b');assert.equal(reloaded.service.budget(reloaded.doc),2);
});

test('declared healing cannot be repeated under a new request ID',async()=>{
 const f=fixture({limit:3});f.world.actions=[{heal:1}];await spend(f.player,1,{kind:'heal',actionIndex:0});
 assert.equal((await spend(f.other,1,{kind:'heal',actionIndex:0})).ok,false);assert.equal(f.world.writes,1);
});

test('an aborted declared heal is rejected without charging blood',async()=>{
 const f=fixture();f.world.actions=[{heal:1,aborted:true}];assert.equal((await spend(f.player,1,{kind:'heal',actionIndex:0})).ok,false);assert.equal(f.world.writes,0);
});

test('a Willpower-only cost is not blocked by an exhausted blood budget',async()=>{
 const f=fixture({limit:1});await spend(f.player,1,{kind:'healFailure',botch:true});
 assert.equal((await spend(f.other,0,{wp:1})).ok,true);assert.equal(f.world.data.system.willpower.value,4);
});

test('forty racing requests cannot exceed a twenty-point round allowance',async()=>{
 const f=fixture({limit:20,blood:100});const results=await Promise.all(Array.from({length:40},(_,i)=>spend(i%2?f.player:f.other)));
 assert.equal(results.filter(r=>r.ok).length,20);assert.equal(f.world.data.system.blood.value,80);assert.equal(f.gm.service.state(f.gm.doc).spent,20);
});

test('old free-play receipts are pruned with explicit Foundry deletion markers',async()=>{
 const f=fixture();f.world.started=false;const receipts=Object.fromEntries(Array.from({length:130},(_,i)=>[`old-${i}`,{}]));
 f.authoritative.flags['vtm-v20']={bloodLedger:{version:1,revision:1,scopes:{},freeReceipts:receipts}};
 const r=await spend(f.gm);assert.equal(r.ok,true);assert.equal(Object.keys(f.world.data.flags['vtm-v20'].bloodLedger.freeReceipts).length,128);
 assert.equal(Object.keys(f.world.lastChanges).filter(k=>k.includes('.freeReceipts.-=')).length,3);
});
