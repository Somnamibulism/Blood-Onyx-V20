import {labels} from '../bloodlines.mjs';
import {names} from './data.mjs';
import {extraNames} from './extra.mjs';
import {lexicon, lexiconRevision} from './lexicon.mjs';
// Названия из ru.4 (старые листы персонажей). Всегда распознаём их,
// даже если новое отображение ориентируется на термины русской V20.
const legacyNames = Object.fromEntries(Object.entries({
  'Цимисх':'Tzimisce', 'Цимисхи':'Tzimisce',
  'Прорицание':'Auspex', 'Химерия':'Chimerstry', 'Затемнение':'Obfuscate',
  'Власть над Тенью':'Obtenebration', 'Могущество':'Potence',
  'Присутствие':'Presence', 'Превращение':'Protean',
  'Смертоносность':'Quietus', 'Изменчивость':'Vicissitude',
}).map(([text,id])=>[text.toLowerCase(),id]));
export function displayName(value) {
  for (const table of [labels, names, extraNames, lexicon]) if (Object.hasOwn(table, value)) return table[value];
  return value;
}
let reverse, revision;
export function invalidateNames() { reverse = undefined; }
export function canonicalName(value) {
  if (value == null) return '';
  if (!reverse || revision !== lexiconRevision) {
    reverse = new Map(Object.entries(legacyNames));
    for (const table of [labels, names, extraNames, lexicon]) {
      for (const [key, ru] of Object.entries(table)) {
        const lower = ru.toLowerCase();
        if (!reverse.has(lower)) reverse.set(lower, key);
      }
    }
    revision = lexiconRevision;
  }
  const text = String(value);
  return reverse.get(text.toLowerCase()) ?? text;
}
// Keep user-entered titles intact; only known shipped titles are translated.
export function russianDocument(data) {
  const clone=structuredClone(data);clone.name=displayName(clone.name);
  for(const field of ['powers','levels']) for(const p of Object.values(clone.system?.[field]||{})) if(p.name)p.name=displayName(p.name);
  return clone;
}
