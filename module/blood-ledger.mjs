import { serialize, syncCondition, capture, remember } from './transactions.mjs';
import {countDamage, rebuildTrack, trackSize} from './health-track.mjs';
import {disciplineLevel} from './discipline-effects.mjs';

const NS = 'vtm-v20';
const FLAG = 'bloodLedger';
const CHANNEL = 'system.vtm-v20';
const physical = ['strength', 'dexterity', 'stamina'];
const clone = value => JSON.parse(JSON.stringify(value));
const values = collection => collection?.contents || (Array.isArray(collection) ? collection : Array.from(collection?.values?.() || []));
const identity = actor => actor?.uuid || (actor?.id ? `Actor.${actor.id}` : null);
const error = message => ({ok:false, error:message});

// Match synthetic actors by UUID, never merely by their prototype's actor ID.
export function bloodCombatContext(actor, game) {
  const uuid = identity(actor);
  if (!uuid) return null;
  const combats = [...new Set([game.combat, ...values(game.combats)].filter(Boolean))];
  for (const combat of combats) {
    if (!(Number(combat.round) > 0) || combat.started === false) continue;
    const combatant = values(combat.combatants).find(c => identity(c.actor) === uuid);
    if (combatant) return {combat, combatant, combatId:combat.id, round:Number(combat.round)};
  }
  return null;
}

function emptyLedger() {return {version:1, revision:0, scopes:{}, freeReceipts:{}};}
function persisted(actor) {
  const ledger = actor.getFlag?.(NS, FLAG);
  return ledger?.version === 1 ? ledger : emptyLedger();
}
function scopeFor(ledger, context) {
  const scope = context && ledger.scopes?.[`${context.combatId}:${context.round}`];
  return scope && scope.round === context?.round ? scope : {spent:0, exemptSpent:0, receipts:{}};
}
function healingReserved(context, excludedIndex, ledger) {
  if (!context) return 0;
  const decl = context.combatant.getFlag(NS, 'declaration');
  const executed = context.combatant.getFlag(NS, 'actSpent') || {};
  const paid = new Set(Object.values(scopeFor(ledger || emptyLedger(),context).receipts || {})
    .map(r=>r.result?.healingActionIndex).filter(Number.isInteger));
  return (decl?.actions || []).reduce((sum, action, index) => sum +
    (index !== excludedIndex && action.heal && !action.aborted && !paid.has(index) && !Object.hasOwn(executed,index) ? Number(action.heal) || 0 : 0), 0);
}

// Each runtime owns its own queue/cache. Production uses a single elected GM;
// tests can create genuinely separate clients sharing only transport/documents.
export function createBloodLedgerClient({getGame, resolveActor, randomID, timeoutMs = 12000, schedule = setTimeout, cancel = clearTimeout} = {}) {
  const queues = new Map(), pending = new Map(), confirmed = new Map();
  let bound = false;
  const gameOf = getGame || (() => globalThis.game);
  const resolve = resolveActor || (async uuid => {
    if (globalThis.fromUuid) return globalThis.fromUuid(uuid);
    return gameOf().actors?.get(uuid.replace(/^Actor\./,''));
  });
  const nextId = randomID || (() => globalThis.foundry?.utils?.randomID?.() || `${Date.now()}-${Math.random()}`);
  function gm() {
    const game = gameOf();
    const elected = game.users?.activeGM;
    if (elected?.active !== false && elected?.isGM !== false && elected?.id) return elected;
    return values(game.users).find(u => u.active && u.isGM) || (game.user?.isGM && game.user.active !== false ? game.user : null);
  }
  function ledgerOf(actor) {
    const local = persisted(actor), receipt = confirmed.get(identity(actor));
    return (receipt?.revision || 0) > (local.revision || 0) ? receipt : local;
  }
  function state(actor) {
    const context = bloodCombatContext(actor, gameOf());
    const scope = scopeFor(ledgerOf(actor), context);
    const limit = Math.max(0, Number(actor.system.bloodPerTurn ?? 1));
    return {combatId:context?.combatId ?? null, round:context?.round ?? null,
      spent:scope.spent || 0, exemptSpent:scope.exemptSpent || 0,
      limit, left:context ? Math.max(0, limit - (scope.spent || 0)) : Infinity};
  }
  function budget(actor, {excludeActionIndex} = {}) {
    const context = bloodCombatContext(actor, gameOf());
    return Math.max(0, state(actor).left - healingReserved(context, excludeActionIndex,ledgerOf(actor)));
  }
  async function commit(request, actor) {
    const game = gameOf();
    const user = game.users?.get?.(request.userId) || (game.user?.id === request.userId ? game.user : null);
    if (!user || (!user.isGM && actor.testUserPermission?.(user,'OWNER') !== true && !(user.id === game.user?.id && actor.isOwner === true)))
      return error('Нет прав на расход ресурсов этого персонажа.');
    const op = request.operation || {};
    if (typeof request.requestId !== 'string' || request.requestId.length > 180) return error('Некорректный номер операции.');
    const fingerprint = JSON.stringify([request.combatId, request.round, op]);
    const ledger = clone(persisted(actor));
    const removedScopes = [], removedFree = [];
    const receipts = [ledger.freeReceipts, ...Object.values(ledger.scopes || {}).map(s => s.receipts)];
    const previous = receipts.map(r => r?.[request.requestId]).find(Boolean);
    if (previous) return previous.fingerprint === fingerprint ? {...previous.result, ledger} : error('Номер операции уже использован для другого запроса.');
    const context = bloodCombatContext(actor, game);
    if ((context?.combatId ?? null) !== request.combatId || (context?.round ?? null) !== request.round)
      return error('Раунд или бой изменился. Повтори действие в текущем раунде.');
    if (context && !gm()) return error('Для синхронного расхода крови в бою нужна активная ведущая.');
    const amount = Number(op.amount), wp = Number(op.wp || 0);
    if (!Number.isInteger(amount) || amount < 0 || !Number.isInteger(wp) || wp < 0 || wp > 20 || amount > 100 || (!amount && !wp))
      return error('Некорректная стоимость действия.');
    const kinds = ['obeahSelf','spend','restore','heal','healFailure','buff','activation','celerityRaw'];
    const kind = op.kind || 'spend';
    if (!kinds.includes(kind)) return error('Неизвестный вид расхода крови.');
    const scope = clone(scopeFor(ledger,context));
    scope.round = context?.round ?? null;
    scope.receipts ||= {};
    if (context && (kind === 'heal' || kind === 'healFailure') && op.actionIndex !== undefined) {
      const action = context.combatant.getFlag(NS,'declaration')?.actions?.[op.actionIndex];
      if (!Number.isInteger(op.actionIndex) || !action?.heal || action.aborted ||
          Object.hasOwn(context.combatant.getFlag(NS,'actSpent') || {},op.actionIndex) ||
          Object.values(scope.receipts).some(r=>r.result?.healingActionIndex === op.actionIndex))
        return error('Это объявленное лечение уже выполнено или больше недоступно.');
    }
    if (context && Object.keys(scope.receipts).length >= 256) return error('Журнал раунда заполнен. Начни новый раунд.');
    let paid = amount, healed = 0;
    const changes = {};
    const blood = Math.max(0, Number(actor.system.blood?.value) || 0);
    const currentWp = Math.max(0, Number(actor.system.willpower?.value) || 0);
    if (kind === 'restore') {
      paid = 0;
      changes['system.blood.value'] = Math.min(Number(actor.system.blood?.max ?? blood + amount), blood + amount);
    }
    if(kind==='obeahSelf'){
      if(disciplineLevel(actor,'Obeah')<3)return error('Требуется Обеа III.');
      const counts=countDamage(actor.system);
      const agg=op.damageType==='aggravated';
      healed=Math.min(amount,agg?counts.agg:counts.leth+counts.bash);
      if(!healed)return error('Таких ран больше нет.');
      paid=healed*(agg?2:1);
      if(agg)counts.agg-=healed;
      else{const n=Math.min(counts.leth,healed);counts.leth-=n;counts.bash-=healed-n;}
      Object.assign(changes,rebuildTrack(actor.system,counts));
    }
    if (kind === 'heal') {
      const counts = countDamage(actor.system);
      healed = Math.min(amount, counts.bash + counts.leth);
      paid = healed;
      if (!healed) return error('Нет обычных повреждений для лечения.');
      let left = healed;
      const lethal = Math.min(counts.leth,left); counts.leth -= lethal; left -= lethal; counts.bash -= left;
      Object.assign(changes,rebuildTrack(actor.system,counts));
    }
    const penalty = kind === 'healFailure' && op.botch === true ? 1 : 0;
    if (penalty) {
      const counts = countDamage(actor.system); counts.bash++;
      counts.bash = Math.max(0, Math.min(counts.bash, trackSize(actor.system) - counts.agg - counts.leth));
      Object.assign(changes,rebuildTrack(actor.system,counts));
    }
    if (kind === 'buff') {
      if (amount !== 1 || !physical.includes(op.attribute)) return error('Неверное усиление атрибута.');
      const buffs = clone(actor.getFlag(NS,'bloodBuffs') || {});
      const base = Number(actor.system.attributes?.[op.attribute]) || 0;
      if (base + (buffs[op.attribute] || 0) >= 10) return error('Атрибут не может превышать 10.');
      buffs[op.attribute] = (buffs[op.attribute] || 0) + 1;
      changes[`flags.${NS}.bloodBuffs`] = buffs;
      if (context && base + buffs[op.attribute] > (actor.system.traitMax || 5) + 1) {
        const decay = clone(actor.getFlag(NS,'bloodBuffDecay') || {}); decay[op.attribute] = context.round;
        changes[`flags.${NS}.bloodBuffDecay`] = decay;
      }
    }
    if (kind === 'activation') {
      if (amount !== 1 || !['potence','celerityBurst','celerityActions'].includes(op.power)) return error('Неверная активация.');
      const discipline = op.power === 'potence' ? 'potence' : 'celerity';
      if (!disciplineLevel(actor,discipline)) return error('Дисциплина не изучена.');
      const active = actor.getFlag(NS,'activeDisciplines') || [];
      if (op.power === 'potence' ? active.includes('potence') : actor.getFlag(NS,op.power)) return error('Эта сила уже активна.');
      changes[`flags.${NS}.activeDisciplines`] = [...new Set([...active,discipline])];
      if (op.power !== 'potence') changes[`flags.${NS}.${op.power}`] = true;
    }
    const exempt = kind === 'celerityRaw';
    if (exempt) {
      const declaration = context?.combatant.getFlag(NS,'declaration');
      if (!context || context.combat.getFlag(NS,'phase') !== 'declaration' || declaration ||
          actor.getFlag(NS,'celerityRawActions') || amount < 1 || amount > disciplineLevel(actor,'celerity'))
        return error('Дополнительные действия Стремительности сейчас недоступны.');
      changes[`flags.${NS}.celerityRawActions`] = amount;
      changes[`flags.${NS}.activeDisciplines`] = [...new Set([...(actor.getFlag(NS,'activeDisciplines') || []),'celerity'])];
    }
    const limit = Math.max(0, Number(actor.system.bloodPerTurn ?? 1));
    const reserved = healingReserved(context, op.actionIndex,ledger);
    if (context && paid > 0 && kind !== 'restore' && !exempt && paid + (scope.spent || 0) + reserved > limit)
      return error('На этот раунд лимит расхода крови уже исчерпан.');
    if (kind !== 'restore' && (paid > blood || wp > currentWp)) return error('Недостаточно крови или Воли.');
    const actualLoss = kind === 'restore' ? 0 : Math.min(blood,paid + penalty);
    if (kind !== 'restore' && amount) changes['system.blood.value'] = blood - actualLoss;
    if (wp) changes['system.willpower.value'] = currentWp - wp;
    if(op.wpFlag){
      if(!['wpSpent','wpIgnoreWounds'].includes(op.wpFlag)||wp!==1||actor.getFlag(NS,op.wpFlag))return error('Воля уже активирована или недоступна.');
      changes['flags.'+NS+'.'+op.wpFlag]=true;
    }
    if (exempt) scope.exemptSpent = (scope.exemptSpent || 0) + actualLoss;
    else scope.spent = (scope.spent || 0) + actualLoss;
    const result = {ok:true,requestId:request.requestId,paid:actualLoss,healed,blood:changes['system.blood.value'],spent:scope.spent,exemptSpent:scope.exemptSpent,
      healingActionIndex:(kind === 'heal' || kind === 'healFailure') && Number.isInteger(op.actionIndex) ? op.actionIndex : null};
    const receipt = {fingerprint,result};
    if (context) {
      scope.receipts[request.requestId] = receipt;
      scope.combatId = context.combatId;
      ledger.scopes[`${context.combatId}:${context.round}`] = scope;
      // Retain every round of existing combats, including GM round rollback.
      // Old deleted combats are bounded; they cannot be valid request contexts.
      const live = new Set([game.combat?.id,...values(game.combats).map(c=>c.id)]);
      const old = Object.keys(ledger.scopes).filter(key=>!live.has(ledger.scopes[key].combatId));
      for (const key of old.slice(0,-8)) {delete ledger.scopes[key]; removedScopes.push(key);}
    } else {
      ledger.freeReceipts[request.requestId] = receipt;
      for (const key of Object.keys(ledger.freeReceipts).slice(0,-128)) {delete ledger.freeReceipts[key]; removedFree.push(key);}
    }
    ledger.revision = (ledger.revision || 0) + 1;
    changes[`flags.${NS}.${FLAG}`] = ledger;
    // Foundry recursively merges objects: omitted keys alone do not delete
    // receipts. Include native deletion markers in the same actor update.
    for (const key of removedScopes) changes[`flags.${NS}.${FLAG}.scopes.-=${key}`] = null;
    for (const key of removedFree) {
      if (!key.includes('.')) changes[`flags.${NS}.${FLAG}.freeReceipts.-=${key}`] = null;
    }
    // Blood, optional WP/health/buff and its durable receipt are one document update.
    const before=globalThis.game?.user?.isGM?capture(actor,Object.keys(changes).filter(k=>!k.includes('.-='))):null;
    await actor.update(changes,{vtmBloodTransaction:request.requestId});
    if(before)remember(actor,actor,op.reason||'Ресурсы',before);
    if(changes['system.health.levels'])try{await syncCondition(actor);}catch(e){globalThis.ui?.notifications?.warn('Проверь статус участника боя.');}
    return {...result,ledger};
  }
  async function handle(request) {
    const game = gameOf(), authority = gm();
    if (authority && authority.id !== game.user?.id) return error('Ведущая изменилась. Повтори запрос.');
    const key = request.actorUuid;
    const previous = queues.get(key) || Promise.resolve();
    const task = previous.catch(()=>{}).then(async () => {
      if (gm() && gm().id !== gameOf().user?.id) return error('Ведущая изменилась. Повтори запрос.');
      const actor = await resolve(key);
      if (!actor || identity(actor) !== key) return error('Персонаж больше не доступен.');
      if (!gm() && bloodCombatContext(actor,game)) return error('Для расхода крови в бою нужна активная ведущая.');
      try {return await serialize(actor,()=>commit(request,actor));} catch (err) {return error(`Не удалось сохранить расход крови: ${err.message || err}`);}
    }).catch(err=>error(`Не удалось сохранить расход крови: ${err.message || err}`));
    queues.set(key,task);
    try {return await task;} finally {if (queues.get(key) === task) queues.delete(key);}
  }
  function acknowledge(actorUuid, result) {
    if (result?.ok && result.ledger) {
      const old = confirmed.get(actorUuid);
      if (!old || result.ledger.revision > old.revision) confirmed.set(actorUuid,result.ledger);
    }
    return result;
  }
  function bind() {
    if (bound) return;
    bound = true;
    gameOf().socket.on(CHANNEL, async data => {
      if (data?.action === 'bloodLedgerRequest') {
        const game = gameOf();
        if (gm()?.id !== game.user?.id || data.gmId !== game.user.id || !data.request?.actorUuid || !data.request?.requestId) return;
        const result = await handle(data.request);
        game.socket.emit(CHANNEL,{action:'bloodLedgerResult',gmId:game.user.id,userId:data.request.userId,actorUuid:data.request.actorUuid,requestId:data.request.requestId,result});
      } else if (data?.action === 'bloodLedgerResult') {
        if (data.userId !== gameOf().user?.id || data.gmId !== gm()?.id) return;
        const item = pending.get(data.requestId);
        if (!item || item.actorUuid !== data.actorUuid) return;
        pending.delete(data.requestId); cancel(item.timer);
        item.resolve(acknowledge(data.actorUuid,data.result));
      }
    });
  }
  async function request(actor, operation, {requestId} = {}) {
    const game = gameOf(), authority = gm(), context = bloodCombatContext(actor,game);
    const actorUuid = identity(actor);
    if (!actorUuid) return error('У персонажа нет сохраняемого идентификатора.');
    const data = {actorUuid,operation:clone(operation),requestId:requestId || `${game.user.id}:${nextId()}`,userId:game.user.id,
      combatId:context?.combatId ?? null,round:context?.round ?? null};
    if (!authority && context) return error('Для синхронного расхода крови в бою нужна активная ведущая.');
    if (!authority || authority.id === game.user.id) {
      // Outside combat an owner may play without a GM; still serialize locally.
      const result = authority ? await handle(data) : await local(actor,data);
      return acknowledge(actorUuid,result);
    }
    bind();
    if (pending.has(data.requestId)) return pending.get(data.requestId).promise;
    let finish;
    const promise = new Promise(resolve => {finish=resolve;});
    const timer = schedule(() => {pending.delete(data.requestId); finish(error('Ведущая не подтвердила расход крови. Проверь журнал перед повтором действия.'));},timeoutMs);
    pending.set(data.requestId,{resolve:finish,timer,actorUuid,promise});
    game.socket.emit(CHANNEL,{action:'bloodLedgerRequest',gmId:authority.id,request:data});
    return promise;
  }
  async function local(actor,data) {
    const key=identity(actor), previous=queues.get(key)||Promise.resolve();
    const task=previous.catch(()=>{}).then(()=>serialize(actor,()=>commit(data,actor))).catch(err=>error(`Не удалось сохранить расход крови: ${err.message || err}`));queues.set(key,task);
    try{return await task;}finally{if(queues.get(key)===task)queues.delete(key);}
  }
  return {request,handle,bind,state,budget};
}

let client;
let hooksBound = false;
function instance() {return client ||= createBloodLedgerClient();}
export function registerBloodLedger() {
  instance().bind();
  if (hooksBound) return;
  hooksBound = true;
  const refresh = actor => {const sheet=actor?.sheet;if(sheet?.rendered)sheet.render();};
  // Reservations live on combatants; their updates don't ordinarily render an
  // ActorSheet. Round changes must also refresh an open resource panel.
  Hooks.on('updateCombatant',combatant=>refresh(combatant.actor));
  Hooks.on('updateCombat',(combat,changes)=>{
    if (Object.hasOwn(changes,'round')) for(const combatant of values(combat.combatants))refresh(combatant.actor);
  });
}
export function bloodRoundState(actor) {return instance().state(actor);}
export function bloodBudgetLeft(actor,options) {return instance().budget(actor,options);}
export async function spendBlood(actor,amount,options={}) {
  const {requestId,...operation} = options;
  const result = await instance().request(actor,{kind:'spend',...operation,amount},{requestId});
  if (!result.ok) {globalThis.ui?.notifications?.warn(result.error); return null;}
  return result;
}
