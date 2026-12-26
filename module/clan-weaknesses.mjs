import {lines} from './bloodlines.mjs';
import { canonicalName } from './ru/naming.mjs';
// Shipped summaries for the clan weakness popup on the sheet header. The
// Authentic Text Manager can replace any of them with the book's own wording.

export const CLAN_WEAKNESSES = {
  "Assamite": "The Tremere blood-curse lingers: drinking another Kindred's vitae inflicts one unsoakable level of lethal damage per blood point, and attempted diablerie brings automatic aggravated damage with none of the usual benefits.",
  "Brujah": "Rolls to resist or guide frenzy are at +2 difficulty, and a Brujah may never spend Willpower to avoid frenzy, only to end one already raging.",
  "Followers of Set": "Children of the serpent fear the sun: sunlight deals two additional health levels of damage to them.",
  "Gangrel": "Every frenzy leaves a lasting animal feature behind; each five such marks permanently lower one Social Attribute by a dot.",
  "City Gangrel": "После безумия появляется звериная черта. Её проявление согласуй с рассказчиком.",
  "Harbingers of Skulls": "Кожа иссохла и плотно обтягивает череп. Внешность всегда равна нулю. Социальные проверки, в которых важна внешность, автоматически проваливаются.",
  "Giovanni": "Their Kiss brings agony instead of bliss: a Giovanni's bite deals double damage to mortal vessels.",
  "Lasombra": "They cast no reflection: mirrors, photographs and recordings all refuse to show them.",
  "Malkavian": "Each Malkavian carries an incurable derangement from the Embrace; Willpower can quiet it for a scene, never remove it.",
  "Nosferatu": "The Embrace twists them horribly: Appearance is always zero, can never rise, and Social rolls that depend on looks fail outright.",
  "Ravnos": "Every Ravnos nurses a signature vice; offered the chance to indulge it, they must roll Self-Control (difficulty 6) or give in.",
  "Toreador": "Faced with genuine beauty, they must roll Self-Control (difficulty 6) or stand entranced while the moment lasts.",
  "Tremere": "The clan's blood binds with frightening ease: two draughts of another vampire's vitae form a full blood bond, the first counting as two.",
  "Tzimisce": "They must rest amid at least two handfuls of earth from a place that mattered in life; each day without it halves their dice pools, down to a single die.",
  "Old Clan Tzimisce": "V20: Старые Цимисхи вынуждены спать с минимум двумя горстями земли родного края. За каждые сутки без неё пул кубиков уменьшается наполовину, вплоть до одного кубика. Штраф исчезает после полноценного дневного сна в родной земле. Их клановые дисциплины: Анимализм, Ясновидение, Доминирование. Колдовство колдунов изучается отдельно и не даётся автоматически.",
  "Ventrue": "Exacting tastes rule them: each Ventrue can feed only from a particular kind of mortal and gains nothing from any other blood.",
  "Salubri Antitribu": "V20: питаются только кровью, полученной насильственно от противника или после схватки с жертвой; добровольная кровь не насыщает. Начальное поколение 10–12. Третий глаз с Валерена 2.",
  "Baali": "Истинная вера и освящённые предметы воздействуют на Баали особенно сильно; последствия отыгрываются согласно V20 (глава о линии крови Баали).",
  "Nagaraja": "V20: нуждаются в сырой человеческой плоти наряду с кровью. Каждая ночь без плоти даёт накопительный штраф −1 куб ко всем Физическим пулам; каждая порция плоти восстанавливает 1 куб. Порция от жертвы причиняет ей 1 непоглощаемый уровень летального урона. Отмечайте голод плоти с ведущим.",
  "Caitiff": "Clanless and scorned: Social rolls against Kindred who know what they are suffer +2 difficulty, and Caitiff may not take Status at character creation.",
  "Pander": "Panders share the Caitiff's lot: +2 difficulty on Social rolls with Kindred who despise the clanless, and no Status at character creation.",
};

for(const [id,line] of Object.entries(lines))CLAN_WEAKNESSES[id]=line[2];
export function hasZeroAppearance(clan) {
  const key = canonicalName(clan).toLowerCase();
  return key === 'samedi' || key === 'gargoyle' || key === 'nosferatu' || key === 'harbingers of skulls';
}

export function clanWeaknessInfo(name) {
  name = canonicalName(name);
  const raw = CLAN_WEAKNESSES[name];
  return raw ? { body: raw } : null;
}

// GM-made clan items extend the built-in list
export function worldClans() {
  return game.items?.filter(i => i.type === 'clan') ?? [];
}

export function clanItemInfo(name) {
  if (!name) return null;
  const w = worldClans().find(i => canonicalName(i.name) === canonicalName(name))?.system?.weakness?.trim();
  return w ? { body: w } : null;
}

export function clanDisciplinesFor(name, fallbackMap) {
  name = canonicalName(name);
  const item = worldClans().find(i => canonicalName(i.name) === name);
  if (item?.system?.disciplines?.length) return item.system.disciplines;
  return fallbackMap?.[name] || [];
}

export function clanOptions(baseList) {
  const names = [...baseList];
  for (const c of worldClans()) if (!names.includes(canonicalName(c.name))) names.push(canonicalName(c.name));
  return names;
}
