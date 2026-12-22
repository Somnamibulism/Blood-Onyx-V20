import test from 'node:test';
import assert from 'node:assert/strict';
import {publicResourceBasis,publicHealthAudit} from '../module/chat-privacy.mjs';
import {buildDamageReport,renderDamageCard,healthChangeAudit} from '../module/combat-report.mjs';
import {powerAuditData} from '../module/ru/power-report.mjs';

globalThis.foundry={utils:{escapeHTML:String},applications:{api:{HandlebarsApplicationMixin:x=>x},sheets:{ItemSheetV2:class{}}}};
globalThis.game={user:{id:'player'},users:[{id:'gm',isGM:true},{id:'gm2',isGM:true},{id:'another-player',isGM:false}],settings:{get:()=> 'raw'},i18n:{localize:x=>x}};
globalThis.CONST={CHAT_MESSAGE_STYLES:{OTHER:0}};
const messages=[];
globalThis.ChatMessage={getSpeaker:({actor})=>({alias:actor.name}),create:async message=>{messages.push(message);return message;}};
globalThis.ui={notifications:{warn:()=>{},info:()=>{}}};
const {whisperActivation}=await import('../module/item-sheet.mjs');

function character(blood=7,willpower=3) {return {name:'Тест',img:'portrait.webp',system:{blood:{value:blood},willpower:{value:willpower}},getFlag:()=>false};}

test('activation reports only Willpower cost, never its remaining balance',async()=>{
 messages.length=0;await whisperActivation(character(29,17),'Величие','','1 WP');
 assert.match(messages[0].content,/1 Willpower spent/);assert.doesNotMatch(messages[0].content,/17|29|remaining|осталось/);
});

test('activation reports only blood cost, never its remaining balance',async()=>{
 messages.length=0;await whisperActivation(character(947,853),'Сила','','2 blood');
 assert.match(messages[0].content,/2 blood spent/);assert.doesNotMatch(JSON.stringify(messages[0]),/947|853|remaining|осталось/);
});

test('mixed costs do not serialize either private stock value',async()=>{
 messages.length=0;await whisperActivation(character(947,853),'Сила','','2 крови + 1 СВ');
 assert.match(messages[0].content,/2 blood spent/);assert.match(messages[0].content,/1 Willpower spent/);
 assert.doesNotMatch(JSON.stringify(messages[0]),/947|853|remaining|осталось/);
});

test('zero resources do not produce the screenshot regression (0 remaining)',async()=>{
 messages.length=0;await whisperActivation(character(0,0),'Величие','','1 WP');
 assert.doesNotMatch(messages[0].content,/0 remaining|\(0|осталось/);
});

test('activation rendering never reads the actor private resource model',async()=>{
 messages.length=0;const actor={name:'Тест',img:'portrait.webp',getFlag:()=>false,get system(){throw Error('private resources were read');}};
 await whisperActivation(actor,'Величие','','1 blood + 1 WP');assert.equal(messages.length,1);
});

test('activation retains its existing whisper recipients',async()=>{
 messages.length=0;await whisperActivation(character(),'Величие','','1 WP');
 assert.deepEqual(messages[0].whisper,['player','gm','gm2']);assert.ok(!messages[0].whisper.includes('another-player'));
});

test('current target Willpower is removed from system-generated public basis',()=>{
 assert.doesNotMatch(publicResourceBasis('Текущая Воля цели: 947'),/947/);
 assert.match(publicResourceBasis('Текущая Воля цели: 947'),/значение скрыто/);
 assert.equal(publicResourceBasis('Сложность из карточки способности'),'Сложность из карточки способности');
});

test('power audit preserves dice and difficulty without a named resource balance',()=>{
 const prepared={power:{difficulty:8},audit:{difficultyBasis:'Текущая Воля цели: 947'}};
 const audit=powerAuditData({prepared,attack:{difficulty:8,total:1,outcome:'success',dice:[{value:9,status:'success'}]}});
 assert.doesNotMatch(audit.basis,/947/);assert.equal(audit.difficulty,8);assert.deepEqual(audit.metrics.values,[9]);
 assert.equal(prepared.audit.difficultyBasis,'Текущая Воля цели: 947');
});

test('public health audit whitelists action confirmation and drops all snapshots',()=>{
 const audit={status:'checked',requested:2,before:'PRIVATE_BEFORE_947',after:'PRIVATE_AFTER_853',diff:'PRIVATE_DIFF',note:'PRIVATE_STOCK',bloodRemaining:947};
 const safe=publicHealthAudit(audit);assert.deepEqual(Object.keys(safe),['status','requested','note']);
 assert.doesNotMatch(JSON.stringify(safe),/PRIVATE|947|853/);assert.equal(safe.requested,2);
});

test('damage report contains this action damage but no full health before or after',()=>{
 const report=buildDamageReport({defenderName:'Цель',dmgSuccesses:5,soakSuccesses:2,netDamage:3,damageType:'lethal',
   healthAudit:{status:'checked',requested:3,before:'PRIVATE_BEFORE_947',after:'PRIVATE_AFTER_853',note:'PRIVATE_NOTE'}});
 assert.doesNotMatch(JSON.stringify(report),/PRIVATE|947|853|Здоровье до|Здоровье после/);
 assert.match(report.final,/применено 3 ур/);assert.ok(report.steps.some(s=>s.label==='Подтверждение записи'));
});

test('health rendering does not pass private values into its template context',async()=>{
 let context;globalThis.renderTemplate=async(path,data)=>{context=data;return JSON.stringify(data);};
 const html=await renderDamageCard({netDamage:2,healthAudit:{status:'checked',requested:2,before:'PRIVATE_BEFORE_947',after:'PRIVATE_AFTER_853',note:'PRIVATE_NOTE'}});
 assert.doesNotMatch(html,/PRIVATE|947|853/);assert.equal(context.healthAudit.before,undefined);assert.equal(context.healthAudit.after,undefined);
});

test('local health verification still receives actual snapshots without mutating them',()=>{
 const before={bash:1,leth:0,agg:0,slots:7},after={bash:1,leth:2,agg:0,slots:7};
 const audit=healthChangeAudit({before,after,requested:2});assert.match(audit.after,/летальных 2/);assert.equal(audit.status,'checked');
 const safe=publicHealthAudit(audit);assert.equal(safe.after,undefined);assert.match(audit.after,/летальных 2/);
});

for(const status of ['remote','saturated','warning'])test(`${status} health confirmation cannot leak a stock value through its note`,()=>{
 const safe=publicHealthAudit({status,requested:2,before:'PRIVATE_BEFORE',after:'PRIVATE_AFTER',note:'Воля: осталось 947; кровь: 853'});
 assert.equal(safe.status,status);assert.doesNotMatch(JSON.stringify(safe),/947|853|PRIVATE/);
});

test('blood-capped Self-Control roll emits no explicit remaining blood quantity',async()=>{
 const {rollDicePool}=await import('../module/dice.mjs');messages.length=0;
 const actor=character(2,3);actor.items=[];Object.assign(actor.system,{attributes:{},abilities:{},virtues:{selfControl:4},humanity:10,woundPenalty:0});
 globalThis.renderTemplate=async(path,data)=>path.includes('roll-result')?JSON.stringify(data):'private dialog';
 globalThis.Dialog=class{constructor(data){this.data=data;}render(){this.data.buttons.roll.callback([{querySelector:()=>({primary:{value:''},secondary:{value:'virtues.selfControl'},modifier:{value:'0'},difficulty:{value:'6'},specialty:{checked:false}})}]);return this;}};
 globalThis.Roll=class{constructor(){this.terms=[{results:[{result:7},{result:6}]}];}async evaluate(){return this;}};
 const result=await rollDicePool(actor,{trait:'virtues.selfControl',label:'Самоконтроль'});
 assert.equal(result.pool,2);assert.equal(messages.length,1);
 assert.doesNotMatch(messages[0].content,/capped by blood pool|blood pool \(2\)|осталось|remaining/);
 assert.match(messages[0].content,/применено ограничение Самоконтроля/);
});
