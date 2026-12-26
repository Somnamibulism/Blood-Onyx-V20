import { effectiveTraitValue } from './discipline-effects.mjs';
export function parseAmmoCapacity(capacity) {
  const parts = String(capacity || '').match(/\d+(?:\s*\+\s*\d+)?/g);
  if (!parts?.length) return null;
  const totals = parts.map((part) =>
    part.split('+').reduce((sum, n) => sum + (parseInt(n.trim(), 10) || 0), 0)
  );
  return Math.max(...totals);
}

export function ammoRemaining(system) {
  const ammo = String(system.ammo ?? '').trim();
  if (/^\d+$/.test(ammo)) return parseInt(ammo, 10);
  return parseAmmoCapacity(system.capacity);
}

export function ammoLabel(system) {
  const capacity = String(system.capacity || '').trim();
  if (!capacity) return '';
  const remaining = ammoRemaining(system);
  return remaining === null ? '' : `${remaining} / ${capacity}`;
}

// Burst is the weapon's own toggle (a legacy star in the rate still counts);
// full auto is any gun cycling 10+ rounds a turn, with system.fullAuto
// overriding the two liars (the burst-only 93R at rate 15, the USAS-12 at 6).
export function fireModeInfo(atk) {
  if (!atk?.isRanged) return null;
  const rateStr = String(atk.rate || '');
  const rateNum = parseInt(rateStr) || 0;
  const burst = atk.burst === true || rateStr.includes('*');
  const auto = atk.fullAuto === 'yes' || (atk.fullAuto !== 'no' && rateNum >= 10);
  if (!burst && !auto) return null;
  return { rateNum, burst, auto };
}

export function signed(value) {
  const n = Number(value) || 0;
  return n > 0 ? `+${n}` : `${n}`;
}

// RAW Celerity extras park far below any real initiative so they flush
// after everyone has acted; label them as what they are
export function slotLabel(init) {
  return init <= -900 ? 'конец раунда' : `инициатива ${init}`;
}

export function traitLabel(path) {
  if (!path) return '';
  if (path === 'willpower') return 'Воля';
  if (path === 'humanity') return 'Человечность';
  const [, key] = path.split('.');
  if (!key) return path;
  return game.i18n.localize(`VTM.${key.charAt(0).toUpperCase() + key.slice(1)}`);
}

export function traitValue(system, path) {
  if (!path) return 0;
  if (path === 'willpower') return system.willpower?.max || 0;
  if (path === 'humanity') return system.humanity || 0;
  const [category, key] = path.split('.');
  return system[category]?.[key] || 0;
}

export function damageDisplay(formula, strength, autoSucc = 0) {
  const raw = String(formula || '').trim();
  const lower = raw.toLowerCase();
  const autoText = autoSucc ? ` +${autoSucc} auto` : '';
  if (!raw || lower === 'str') return `Str (${strength})${autoText}`;
  if (lower.startsWith('str')) {
    const bonus = parseInt(lower.replace(/str\+?/, ''), 10) || 0;
    return bonus ? `Str${signed(bonus)} (${strength + bonus})${autoText}` : `Str (${strength})${autoText}`;
  }
  return raw;
}

export function poolDisplay(actor, primary, secondary, accuracyMod = 0) {
  const traits = [primary, secondary].filter(Boolean);
  const parts = traits.map((path) => traitLabel(path));
  const total =
    traits.reduce((sum, path) => sum + effectiveTraitValue(actor, path), 0) + (Number(accuracyMod) || 0);
  if (accuracyMod) parts.push(`Accuracy ${signed(accuracyMod)}`);
  return `${parts.join(' + ')} (${total})`;
}
