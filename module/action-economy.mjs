import {effectiveTraitValue} from './discipline-effects.mjs';

// V20 pp.142, 271: unspent Celerity dots and blood buffs affect initiative;
// wounds also reduce the static rating used to break ties.
export function initiativeValues(actor) {
  const dexterity = effectiveTraitValue(actor, 'attributes.dexterity');
  const wits = effectiveTraitValue(actor, 'attributes.wits');
  return {rating: dexterity + wits + (actor.system.woundPenalty || 0)};
}

export function isPhysicalAction(action) {
  if (action.defense || action.reload || action.physical || action.source === 'jump') return true;
  // Discipline attacks with mental activation pools are not Celerity actions.
  if (['horrid-reality','taste-of-death','abyss-tentacle-constrict'].includes(action.attackId)) return false;
  if (action.attackId && !action.attackId.startsWith('custom-')) return true;
  return (action.traits || []).some(path => /^attributes\.(strength|dexterity|stamina)$/.test(path));
}

// Defense can be used reactively at any initiative. Every other action after
// the first is parked at round end; pass preserves A1, B1, A2, B2 ordering.
export function roundEndActions(actions, initiative) {
  let first = true, pass = 0;
  const slots = [];
  actions.forEach((action, idx) => {
    if (action.heal || action.aborted || action.fullDefense) return;
    if (first) {first = false; return;}
    if (!action.defense) slots.push({idx, init: -1000 + initiative, pass: pass++});
  });
  return slots;
}

export function compareDeferred(a, b) {
  if (a.init <= -900 && b.init <= -900 && (a.pass ?? 0) !== (b.pass ?? 0))
    return (a.pass ?? 0) - (b.pass ?? 0);
  return b.init - a.init;
}
