// Only system-generated metadata passes through these helpers. Player-written
// chat, actor names and narrative text are never globally rewritten.
export function publicResourceBasis(value) {
  return String(value ?? '').replace(/Текущая\s+Воля\s+цели\s*:\s*\d+/giu,
    'Параметр цели по правилам силы (значение скрыто)');
}

// Keep confirmation of this action, never a before/after character snapshot.
// Whitelist the output instead of passing private fields to a chat template.
export function publicHealthAudit(audit) {
  if (!audit) return null;
  const requested = Math.max(0,Number(audit.requested) || 0);
  const status = ['checked','remote','saturated','warning'].includes(audit.status) ? audit.status : 'warning';
  const note = !requested ? 'Нанесено 0: запись здоровья не требовалась.'
    : status === 'remote' ? 'Запрос изменения здоровья передан ведущей.'
    : status === 'saturated' ? 'Новых отметок не добавлено; дальнейший исход определяет ведущая по V20.'
    : status === 'warning' ? 'ВНИМАНИЕ: запись результата в лист не подтверждена. Проверь целевой токен и права записи.'
    : 'Изменение здоровья записано в лист цели.';
  return {status,requested,note};
}
