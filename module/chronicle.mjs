import {
  flag,
  requireGM,
  integer,
  optionsFor,
  pathName,
  grantXP,
  requestXP,
  approveXP,
  refundXP,
} from './advancement.mjs';
import {
  book,
  writeBook,
  markContact,
  nightPlan,
  endNight,
  privateRoll,
  torpor,
  tryWake,
  durations,
  datePlus,
  readyDate,
  bond,
  rite,
  startSoul,
  soulRoll,
  finishSoul,
} from './night.mjs';
import { NS, lastAction, undo, restoreSnapshot, serialize, syncCondition } from './transactions.mjs';
import {
  playingActors,
  modes,
  effects,
  known,
  resolvePower,
  dismiss,
  expire,
  armAction,
  advanceRitual,
  saveEffect,
} from './power-scenes.mjs';
import { displayName } from './ru/naming.mjs';

const esc = (x) =>
  String(x ?? '').replace(
    /[<>"'&]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '&': '&amp;' }[c])
  );
const button = (k, label, v = '', cls = '') =>
  `<button type="button" class="${cls}" data-op="${k}" data-v="${esc(v)}">${esc(label)}</button>`;
const field = (label, inside) => `<label>${label}${inside}</label>`;
const input = (key, value = '', type = 'text', extra = '') =>
  `<input type="${type}" name="${key}" value="${esc(value)}" ${extra}>`;
const number = (key, n, min = 0, max = 9999) => input(key, n, 'number', `min="${min}" max="${max}" step="1"`);
const check = (key, label, on = false) =>
  `<label class="bo-check"><input type="checkbox" name="${key}" ${on ? 'checked' : ''}>${esc(label)}</label>`;
const opt = (id, label, pick) =>
  `<option value="${esc(id)}" ${id === pick ? 'selected' : ''}>${esc(label)}</option>`;
const select = (key, rows, pick, attrs = '') =>
  `<select name="${key}" ${attrs}>${rows.map(([id, label]) => opt(id, label, pick)).join('')}</select>`;
const row = (...parts) => '<div class="bo-row">' + parts.join('') + '</div>';
const hint = (t) => '<p class="bo-hint">' + esc(t) + '</p>';
const box = (title, ...body) => '<section><h3>' + esc(title) + '</h3>' + body.join('') + '</section>';
const hot = (k, t, v) => button(k, t, v, 'bo-hot');
const list = (rows) => (rows.length ? rows.join('') : hint('Пока нет записей.'));
const label = (a) => a.name + (a.isToken ? ' · токен ' + (a.token?.id || a.id).slice(-4) : '');
const targets = (all, selected, key = 'target', extra = '') =>
  select(
    key,
    all.map((x) => [x.uuid, label(x)]),
    selected,
    extra
  );
const stamp = (n) => new Date(n).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const dieText = (r) => r.dice.join(' · ') + '  →  ' + (r.botch ? 'Критический провал' : r.total + ' усп.');
const views = {
  party: 'Котерия',
  xp: 'Развитие',
  powers: 'Силы и ритуалы',
  ties: 'Узы крови',
  soul: 'Торпор и диаблери',
};
const summary = (a) => (a.type === 'vampire' ? pathName(a) + ' · ' + a.system.humanity : '—');
const statuses = [
  ['vtm-prone', 'Лежит'],
  ['vtm-blinded', 'Ослепление'],
  ['vtm-dazed', 'Оглушение'],
  ['vtm-frenzy', 'Безумие'],
  ['vtm-rotschreck', 'Ротшрек'],
];
let panel;
export class Chronicle {
  constructor(a, tab) {
    this.gm = game.user.isGM;
    if (!this.gm && !a?.isOwner) throw Error('Открой свой лист.');
    this.scene = a;
    this.view = this.gm ? tab || 'party' : 'xp';
    this.scope = 'party';
    this.msg = '';
    this.mode = '';
    this.dest = '';
  }
  open() {
    this.el = document.createElement('div');
    this.el.className = 'bo-chronicle';
    this.el.role = 'dialog';
    this.el.setAttribute('aria-label', this.gm ? 'Панель Рассказчика' : 'Развитие');
    this.el.innerHTML =
      '<header><b>Blood Onyx</b><span>' +
      (this.gm ? 'Панель Рассказчика' : 'Персонаж') +
      '</span>' +
      button('refresh', 'Обновить') +
      button('close', 'Закрыть') +
      '</header><nav></nav><div class="bo-tools"></div><div class="bo-content"></div><footer role="status"></footer>';
    this.el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && !this.busy) this.close();
    });
    const header = this.el.querySelector('header');
    header.onpointerdown = (e) => {
      if (e.target.closest('button')) return;
      const r = this.el.getBoundingClientRect();
      const dx = e.clientX - r.left,
        dy = e.clientY - r.top;
      header.setPointerCapture(e.pointerId);
      header.onpointermove = (p) => {
        this.el.style.left = Math.max(0, Math.min(innerWidth - r.width, p.clientX - dx)) + 'px';
        this.el.style.top = Math.max(0, Math.min(innerHeight - 60, p.clientY - dy)) + 'px';
        this.el.style.transform = 'none';
      };
      header.onlostpointercapture = () => (header.onpointermove = null);
    };
    this.el.addEventListener('change', (ev) => {
      const t = ev.target;
      if (this.view === 'dawn' && t.name?.startsWith('dawn')) {
        const c = this.plan?.costs[Number(t.name.slice(4))];
        if (c) t.checked ? this.excluded.delete(c.id) : this.excluded.add(c.id);
      }
      if (t.name === 'actor') {
        this.scene = this.by(t.value);
        this.mode = '';
        this.dest = '';
        this.msg = '';
        this.paint();
      }
      if (t.name === 'scope') {
        this.scope = t.value;
        this.paint();
      }
      if (t.name === 'mode') {
        this.mode = t.value;
        this.paint();
      }
      if (t.name === 'target') this.dest = t.value;
      if (t.name === 'buy') this.price();
    });
    this.el.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-op]');
      if (!btn || this.busy) return;
      const { op, v } = btn.dataset;
      if (op === 'close') return this.close();
      this.busy = true;
      this.el.setAttribute('aria-busy', 'true');
      this.msg = '';
      try {
        const result = await this.action(op, v);
        if (typeof result === 'string') this.msg = result;
        if (!this.msg && !['tab', 'select', 'open', 'refresh'].includes(op))
          this.msg = result === false ? 'Отменено.' : 'Готово.';
        if (result !== false)
          this.paint(!['tab', 'select', 'previewNight', 'endNight', 'cancelNight'].includes(op));
        else this.notice();
      } catch (err) {
        this.msg = err.message;
        this.notice(true);
        console.warn('Blood Onyx', err);
      } finally {
        this.busy = false;
        this.el.removeAttribute('aria-busy');
      }
    });
    this.el.addEventListener('input', () => {
      this.el.dataset.dirty = '1';
    });
    document.body.append(this.el);
    try {
      this.paint();
      this.el.querySelector('button').focus();
    } catch (e) {
      this.close();
      throw e;
    }
  }
  notice(error = false) {
    const bar = this.el.querySelector('footer');
    bar.textContent = this.msg || 'Esc — закрыть · Потяни за заголовок, чтобы переместить окно.';
    bar.classList.toggle('bo-error', error);
  }
  close() {
    clearTimeout(this.timer);
    this.el.remove();
    if (panel === this) panel = null;
  }
  by(id) {
    return this.all.find((a) => a.uuid === id);
  }
  get(key) {
    return this.el.querySelector('[name="' + key + '"]');
  }
  val(key) {
    return this.get(key)?.value?.trim() || '';
  }
  checked(key) {
    return this.get(key)?.checked || false;
  }
  choices(key) {
    return Array.from(this.get(key)?.selectedOptions || [], (x) => this.by(x.value)).filter(Boolean);
  }
  price() {
    const q = this.quotes.find((x) => x.id === this.val('buy'));
    if (!q) return;
    const left = this.scene.system.experience.current - q.cost;
    this.el.querySelector('[data-price]').textContent =
      q.n +
      ' → ' +
      (q.n + 1) +
      ' · ' +
      q.cost +
      ' опыта · ' +
      (left < 0 ? 'не хватает ' + -left : 'останется ' + left);
    this.el.querySelector('[data-op="request"]').disabled = left < 0;
  }
  paint(keep = false) {
    if (this.gm && !game.user.isGM) return this.close();
    if (!this.gm && !this.scene?.isOwner) return this.close();
    this.all = this.gm ? playingActors().filter((x) => ['mortal', 'vampire'].includes(x.type)) : [this.scene];
    this.all.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    this.scene = this.by(this.scene?.uuid) || this.all.find((a) => a.hasPlayerOwner) || this.all[0];
    delete this.el.dataset.dirty;
    const a = this.scene;
    this.el.querySelector('nav').innerHTML = Object.entries(views)
      .filter(([id]) => this.gm || ['xp', 'powers'].includes(id))
      .map(([id, t]) => button('tab', t, id, id === this.view ? 'bo-active' : ''))
      .join('');
    const content = this.el.querySelector('.bo-content'),
      pos = keep ? content.scrollTop : 0;
    this.db = this.gm ? book() : null;
    this.night = this.db?.night || new Date().toISOString().slice(0, 10);
    if (this.gm && this.view === 'dawn') {
      this.el.querySelector('.bo-tools').innerHTML = '';
      content.innerHTML = this.dawn();
      content.scrollTop = 0;
      this.notice();
      return;
    }
    const finish =
      this.gm && game.users.activeGM?.id === game.user.id
        ? hot('previewNight', this.db.closing ? 'Продолжить завершение ночи' : 'Завершить ночь')
        : '';
    this.el.querySelector('.bo-tools').innerHTML = !a
      ? finish
      : row(
          this.gm ? field('Персонаж', targets(this.all, a.uuid, 'actor')) : '<b>' + esc(a.name) + '</b>',
          button('open', 'Открыть лист'),
          this.gm
            ? field('Игровая ночь', input('date', this.night, 'date', this.db.closing ? 'disabled' : '')) +
                (this.db.closing ? '' : button('date', 'Задать ночь')) +
                finish
            : ''
        );
    content.innerHTML = !a ? hint('Создай персонажа в каталоге Foundry.') : this[this.view](a);
    if (this.view === 'xp' && this.get('buy')) this.price();
    content.scrollTop = pos;
    this.notice();
  }
  dawn() {
    this.plan = null;
    try {
      this.plan = nightPlan(this.db, this.night, this.all);
    } catch (e) {
      return box('Завершение ночи', hint(e.message), button('cancelNight', 'Назад'));
    }
    const { night, next, costs, ties } = this.plan;
    const people = costs.map((c, i) =>
      row(
        c.skip
          ? hint(c.name + ' · ' + c.skip)
          : check('dawn' + i, c.name + ' · ' + c.blood + ' → ' + (c.blood - 1), !this.excluded?.has(c.id))
      )
    );
    const links = ties.map((t) =>
      row(
        hint(
          t.from +
            ' → ' +
            t.to +
            ' · ' +
            (t.skip || t.before + ' → ' + t.after + (t.next ? ' · Следующий срок ' + t.next : ' · Узы сняты'))
        )
      )
    );
    return (
      box(
        'Завершить ночь ' + night + ' → ' + next,
        hint(
          this.db.closing
            ? 'Расчёт прервался. Сохранённые списания учтены. Продолжи, чтобы перевести дату.'
            : 'За пробуждение спишется 1 пункт крови с каждого отмеченного листа. Учитываются и игроки офлайн. Сними отметку, если персонаж пропускает ночь.'
        ),
        people.length ? people.join('') : hint('У игроков нет вампиров для списания.')
      ) +
      box(
        'Ослабление Уз крови',
        links.length ? links.join('') : hint('На эту дату изменений нет.'),
        links.length && !this.db.closing
          ? hint(
              'Если встреча с регентом состоялась, отметь «Был контакт» во вкладке «Узы крови» до подтверждения.'
            )
          : ''
      ) +
      row(
        button('cancelNight', this.db.closing ? 'Назад' : 'Отмена'),
        hot('endNight', 'Подтвердить переход на ' + next)
      )
    );
  }
  party(a) {
    const members = this.all.filter(
      (x) => x.hasPlayerOwner || game.users.some((u) => u.character?.uuid === x.uuid)
    );
    const set =
      this.scope === 'party' && members.length
        ? members
        : this.scope === 'scene'
        ? this.all.filter((x) => canvas.tokens?.placeables?.some((t) => t.actor === x))
        : this.all;
    const pending = this.all.filter((x) => flag(x, 'xpPending')?.id);
    const trs = set
      .map((x) => {
        const s = x.system;
        return `<tr class="${x === a ? 'chosen' : ''}"><td>${button('select', label(x), x.uuid)}${
          flag(x, 'torpor')?.active ? '<em>Торпор</em>' : ''
        }</td><td>${s.blood ? s.blood.value + '/' + s.blood.max : '—'}</td><td>${s.willpower.value}/${
          s.willpower.max
        }</td><td>${s.health.value}/${s.health.max}</td><td>${esc(summary(x))}</td><td>${button(
          'xp',
          s.experience.current + (flag(x, 'xpPending')?.id ? ' •' : ''),
          x.uuid
        )}</td></tr>`;
      })
      .join('');
    const last = lastAction(a),
      backup = flag(a, 'lastBuild');
    return (
      row(
        field(
          'Показать',
          select(
            'scope',
            [
              ['party', members.length ? 'Котерия' : 'Все · нет игроков'],
              ['all', 'Все персонажи'],
              ['scene', 'На сцене'],
            ],
            this.scope
          )
        ),
        ...pending.map((x) => button('xp', 'Заявка · ' + x.name, x.uuid))
      ) +
      '<div class="bo-over"><table><thead><tr><th>Персонаж</th><th>Кровь</th><th>Воля</th><th>Здоровье</th><th>Человечность / Путь</th><th>Опыт</th></tr></thead><tbody>' +
      trs +
      '</tbody></table></div>' +
      box(
        'Действия · ' + esc(a.name),
        row(
          field('Выдать опыт', number('award', 1, 1)),
          field('Причина', input('why', 'За сессию')),
          hot('grant', 'Выдать'),
          button('tab', 'Развитие', 'xp')
        ),
        row(
          field('Тайная проверка · кубы', number('dice', 5, 1, 100)),
          field('Сложность', number('diff', 6, 2, 10)),
          button('secret', 'Бросить для себя')
        ),
        row(
          field(
            'Состояние',
            select(
              'condition',
              statuses.map(([id, n]) => [id, (a.statuses?.has(id) ? '✓ ' : '') + n])
            )
          ),
          button('toggle', 'Наложить / снять'),
          button('tab', 'Эффекты · ' + effects(a).length, 'powers')
        ),
        last
          ? row(button('undo', 'Отменить последнее изменение · ' + last))
          : hint('Отмена доступна для последних ран, лечения, боеприпасов или расхода в этом сеансе.'),
        backup ? row(button('restore', 'Восстановить сборку · ' + stamp(backup.at))) : ''
      )
    );
  }
  xp(a) {
    const xp = a.system.experience,
      req = flag(a, 'xpPending'),
      log = flag(a, 'xpLog') || [];
    this.quotes = optionsFor(a);
    const groups = new Map();
    for (const q of this.quotes) {
      if (!groups.has(q.group)) groups.set(q.group, []);
      groups
        .get(q.group)
        .push(opt(q.id, q.label + ' · ' + q.n + ' → ' + (q.n + 1) + ' · ' + q.cost + ' опыта'));
    }
    const buy =
      '<select name="buy">' +
      [...groups]
        .map(([g, opts]) => '<optgroup label="' + g + '">' + opts.join('') + '</optgroup>')
        .join('') +
      '</select>';
    return (
      box(
        'Доступно ' + xp.current + ' · за всё время ' + xp.total,
        req?.id
          ? row(
              '<strong>' +
                esc(req.label) +
                ' · ' +
                req.n +
                ' → ' +
                (+req.n + 1) +
                ' · ' +
                req.cost +
                ' опыта</strong>',
              this.gm ? hot('approve', 'Подтвердить', req.at) : hint('Ожидает решения Рассказчика'),
              button('cancel', 'Отменить заявку', req.at)
            )
          : this.quotes.length
          ? row(
              field('Повысить на одну точку', buy),
              '<output data-price></output>',
              hot('request', this.gm ? 'Купить' : 'Подать заявку')
            )
          : hint('Все доступные черты достигли предела.'),
        hint(
          'Система пересчитает цену перед покупкой. Изменение добродетели за опыт оставляет Волю и рейтинг пути прежними.'
        ),
        this.gm
          ? row(
              field('Выдать опыт', number('award', 1, 1)),
              field('Причина', input('why', 'За сессию')),
              button('grant', 'Выдать')
            )
          : ''
      ) +
      box(
        'История опыта',
        this.gm && log.some((x) => x.kind === 'buy' && !x.refunded)
          ? button('refund', 'Вернуть последнюю покупку')
          : '',
        list(
          [...log]
            .reverse()
            .map((x) =>
              row(
                '<small>' + stamp(x.at) + '</small>',
                '<span>' + esc(x.label) + (x.refunded ? ' · возврат проведён' : '') + '</span>',
                '<b>' + (x.amount > 0 ? '+' : '') + x.amount + '</b>'
              )
            )
        )
      )
    );
  }
  ties(a) {
    const db = this.db,
      others = this.all.filter((x) => x !== a && x.type === 'vampire');
    const ties = db.bonds.filter((b) => b.from === a.uuid || b.to === a.uuid);
    const names = (b) => [this.by(b.from)?.name || '?', this.by(b.to)?.name || '?'].map(esc).join(' → ');
    const rows = ties.map((b) =>
      row(
        '<span>' + names(b) + ' · ' + (b.type === 'bond' ? 'Узы ' : 'Винкулум ') + b.n + '</span>',
        '<small>' + esc(b.dates.join(' · ')) + '</small>',
        b.next
          ? hint(
              (b.contact ? 'Контакт ' + b.contact + ' · ' : '') +
                'Без контакта Узы ослабнут ' +
                b.next +
                (b.next <= this.night ? ' · срок наступил' : '')
            )
          : '',
        b.next ? button('contact', 'Был контакт', db.bonds.indexOf(b)) : '',
        b.next ? button('reduce', 'Ослабить', db.bonds.indexOf(b)) : '',
        button('removeBond', 'Удалить', db.bonds.indexOf(b))
      )
    );
    return (
      box(
        'Вассал → регент',
        hint(
          '«Учесть ночь» усиливает Узы один раз за ночь. «Был контакт» только переносит срок ослабления. Обе отметки не меняют запас крови.'
        ),
        others.length
          ? row(
              field('Регент', targets(others, this.dest)),
              check('mutual', 'Взаимные Узы'),
              hot('drink', 'Учесть ночь')
            )
          : '',
        list(rows)
      ) +
      box(
        'Ваулдери',
        hint(
          'Текущий персонаж участвует. Выбери остальных через Ctrl или ⌘. Система бросит по d10 для каждой направленной связи.'
        ),
        row(
          field('Участники', targets(others, null, 'pack', 'multiple size="4"')),
          hot('rite', 'Провести обряд')
        ),
        db.rites.length
          ? hint(
              db.rites.at(-1).night +
                ' · ' +
                db.rites
                  .at(-1)
                  .rolls.map((x) =>
                    [this.by(x.from)?.name, '→', this.by(x.to)?.name, '·', x.die, '⇒', x.n].join(' ')
                  )
                  .join(' / ')
            )
          : ''
      )
    );
  }
  soul(a) {
    if (a.type !== 'vampire') return hint('Выбери вампира.');
    const t = flag(a, 'torpor'),
      s = this.db.souls[a.uuid],
      h = a.system.humanity;
    const other = this.all.filter((x) => x.type === 'vampire' && x !== a);
    return (
      box(
        'Торпор · ' + summary(a),
        t?.active
          ? row(
              hint(t.cause + ' · ' + t.night + ' → ' + t.until),
              button('wakeRoll', 'Проверка · 1 кровь'),
              hot('wake', 'Пробудить вручную'),
              t.result ? hint(t.attempt + ' · ' + dieText(t.result)) : ''
            )
          : row(
              field('Причина', input('cause', 'Ранения')),
              field(
                'Проверить пробуждение · ' + durations[h],
                input('until', readyDate(this.night, h), 'date')
              ),
              hot('sleep', 'Ввести в торпор')
            ),
        hint('Срок можно исправить вручную. Пробуждение подтверждает Рассказчик. Раны остаются на листе.')
      ) +
      box(
        'Диаблери',
        !s?.running
          ? other.length
            ? row(
                field('Обескровленная жертва', targets(other, this.dest)),
                button('start', 'Начать попытку')
              )
            : hint('Нужен ещё один вампир.')
          : row(
              hint(
                (this.by(s.target)?.name || 'Жертва') +
                  ' · ' +
                  s.score +
                  ' из ' +
                  s.need +
                  ' успехов · ' +
                  s.rounds.length +
                  ' проверок'
              ),
              s.failed
                ? hint('Попытка прервана.')
                : s.score < s.need
                ? hot('soulRoll', 'Сила · сложность 9')
                : row(
                    field(
                      'Новое поколение',
                      number(
                        'generation',
                        Math.min(a.system.generation, Math.max(s.generation, a.system.generation - 1)),
                        3,
                        a.system.generation
                      )
                    ),
                    field(
                      'Человечность / Путь',
                      number('morality', pathName(a) === 'Человечность' ? Math.max(0, h - 1) : h, 0, 10)
                    ),
                    field(
                      'След в ауре до',
                      input(
                        'aura',
                        datePlus(this.night, 12 * Math.max(1, a.system.generation - s.generation)),
                        'date'
                      )
                    ),
                    hot('finish', 'Подтвердить исход')
                  ),
              button('stop', 'Закрыть попытку')
            ),
        hint(
          'Успехи учитываются здесь. Здоровье и лист жертвы не меняются. Последствия и исключения определяет Рассказчик.'
        ),
        ...(this.db.history || [])
          .filter((x) => x.actor === a.uuid)
          .map((x) =>
            hint(
              x.night +
                ' · ' +
                (this.by(x.target)?.name || 'Жертва') +
                ' · след до ' +
                x.until +
                (this.night > x.until ? ' · истёк' : '')
            )
          )
      )
    );
  }
  powers(a) {
    const choices = known(a);
    const k = choices.includes(this.mode) ? this.mode : choices[0];
    const current = effects(a);
    const targetId = this.dest || (k === 'heal' ? a.uuid : this.all.find((t) => t !== a)?.uuid);
    const rows = current.map((e) => {
      const details = [
        e.by,
        e.note,
        e.end ? 'до раунда ' + e.end : '',
        e.kind === 'arm' ? 'Сила ' + e.str + ' · Ловкость ' + e.dex + ' · здоровье ' + e.hp : '',
        e.armor ? 'броня +' + e.armor : '',
        e.penalty ? '−' + e.penalty + ' куб.' : '',
        e.attr
          ? displayName(e.attr[0].toUpperCase() + e.attr.slice(1)) + ' ' + (e.delta > 0 ? '+' : '') + e.delta
          : '',
        e.kind === 'ritual'
          ? e.done
            ? dieText(e.result) + ' · ' + e.duration
            : 'осталось ' + e.remaining + ' мин'
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return row(
        '<strong>' + esc(e.label) + '</strong>',
        hint(details),
        this.gm
          ? [
              e.kind === 'arm' && !e.hold ? button('grab', 'Захват', e.id) : '',
              e.kind === 'arm' ? button('hitArm', '−1 здоровье', e.id) : '',
              e.spirit ? button('spirit', 'Лист духа', e.spirit) : '',
              e.kind === 'ritual' && !e.done ? button('advance', 'Продвинуть', e.id) : '',
              button('clear', 'Завершить', e.id),
            ].join('')
          : ''
      );
    });
    const timer = current.some((e) => e.kind === 'ritual' && !e.done);
    const arms = current.some((e) => e.kind === 'arm' && !e.hold);
    const listBox = box(
      'Действует на персонаже',
      this.gm && timer ? row(field('Прошло минут', number('elapsed', 5, 1, 99999))) : '',
      this.gm && arms
        ? row(
            field(
              'Цель захвата',
              targets(
                this.all.filter((x) => x !== a),
                this.dest,
                'grabTarget'
              )
            )
          )
        : '',
      list(rows)
    );
    if (!this.gm)
      return (
        listBox +
        box(
          'Изученные силы',
          hint('Бросок и активация доступны в карточке. Длительные эффекты ведёт Рассказчик.'),
          row(
            ...Array.from(a.items)
              .filter((i) => ['discipline', 'ritual', 'path'].includes(i.type) && i.system.level > 0)
              .map((i) => button('card', displayName(i.name), i.id))
          )
        )
      );
    if (!k) return listBox + hint('Здесь появятся действия изученных дисциплин и ритуалов.');
    const need = !['arm', 'armor', 'ritual'].includes(k);
    const multi = k === 'group';
    const roll = !['spirit', 'heal', 'ritual'].includes(k);
    const descriptions = {
      order: 'Система сверит поколения. Приказ и его длительность останутся на цели.',
      group: 'Выбери цели через Ctrl или ⌘. Один бросок на группу. Сопротивление можно включить отдельно.',
      arm: 'За каждый успех появится щупальце. Захват и здоровье доступны в списке эффектов.',
      fog: 'В центре токена появится круг на сцене. Видимость и освещение определяет Рассказчик.',
      pain: 'Требуется контакт. Заверши эффект после разрыва контакта.',
      shape: 'Изменение применяется к расчётам физических характеристик. Исходные точки сохраняются.',
      armor: 'Каждый успех добавляет броню против ударного и летального урона, до пяти точек.',
      spirit: 'Выбери уже созданного духа. Через привязку можно открыть его лист и управлять действиями.',
      ritual:
        'После отсчёта времени пройдёт проверка по параметрам карточки. Компоненты учитываются текстом.',
      heal: 'Одна кровь за обычную рану, две за аггравированную. Укажи число уровней.',
    };
    return (
      box(
        'Применить силу',
        row(
          field(
            'Действие',
            select(
              'mode',
              choices.map((id) => [id, displayName(modes[id][1]) + ' · ' + modes[id][0]]),
              k
            )
          ),
          need
            ? field(
                multi ? 'Цели' : k === 'spirit' ? 'Дух' : 'Цель',
                targets(this.all, multi ? null : targetId, 'target', multi ? 'multiple size="4"' : '')
              )
            : ''
        ),
        hint(descriptions[k]),
        row(
          k === 'heal'
            ? field(
                'Раны',
                select('type', [
                  ['normal', 'Обычные'],
                  ['aggravated', 'Аггравированные'],
                ])
              )
            : '',
          ['heal', 'pain'].includes(k)
            ? field(k === 'pain' ? 'Пунктов крови' : 'Уровни', number('amount', 1, 1, 20))
            : '',
          k === 'shape'
            ? field(
                'Характеристика',
                select('attr', [
                  ['strength', 'Сила'],
                  ['dexterity', 'Ловкость'],
                  ['stamina', 'Выносливость'],
                ])
              ) + field('Изменение', number('delta', 1, -5, 5))
            : '',
          k === 'fog' ? field('Радиус на карте', number('radius', 5, 1, 200)) : '',
          k === 'ritual'
            ? field(
                'Ритуал',
                select(
                  'item',
                  a.items.filter((i) => i.type === 'ritual').map((i) => [i.id, i.name])
                )
              ) +
                field('Минут', number('minutes', 5, 1, 99999)) +
                field('Срок действия', input('duration', 'Сцена'))
            : '',
          k !== 'heal'
            ? field(k === 'ritual' ? 'Компоненты' : k === 'order' ? 'Приказ' : 'Заметка', input('note'))
            : '',
          k !== 'heal' && game.combat?.started
            ? field('Раундов · 0 до конца боя', number('rounds', 0, 0, 999))
            : ''
        ),
        roll
          ? row(
              check('prior', 'Уже бросили и оплатили'),
              field('Готовые успехи', number('hits', 1, 1, 50)),
              ['order', 'group'].includes(k)
                ? check('resist', 'Встречная Воля') + field('Сложность', number('diff', 6, 2, 10))
                : ''
            )
          : '',
        hot('apply', k === 'ritual' ? 'Начать ритуал' : 'Применить')
      ) + listBox
    );
  }
  async action(op, v) {
    const a = this.scene,
      night = this.night;
    if (!this.gm && !a?.isOwner) throw Error('Нет доступа к листу.');
    if (this.gm && !game.user.isGM) {
      this.close();
      return false;
    }
    if (a && op !== 'refresh' && this.gm && !playingActors().some((x) => x === a))
      throw Error('Персонаж удалён. Обнови окно.');
    if (op === 'tab') {
      if (!this.gm && !['xp', 'powers'].includes(v)) return false;
      this.view = v;
      return;
    }
    if (op === 'refresh') return;
    if (op === 'open' || op === 'card') {
      (op === 'open' ? a : a.items.get(v)).sheet.render(true);
      this.close();
      return;
    }
    if (op === 'request') {
      const id = this.val('buy'),
        q = this.quotes.find((x) => x.id === id);
      if (!q || !confirm(q.label + ' ' + q.n + ' → ' + (q.n + 1) + ' за ' + q.cost + ' опыта?')) return false;
      await requestXP(a, id);
      if (this.gm) await approveXP(a, flag(a, 'xpPending').at);
      return;
    }
    if (op === 'cancel') {
      if (flag(a, 'xpPending')?.at !== +v) throw Error('Заявка изменилась.');
      return a.unsetFlag(NS, 'xpPending');
    }
    requireGM();
    if (op === 'cancelNight') {
      this.view = this.previousView || 'party';
      return 'Возврат к панели.';
    }
    if (op === 'endNight') {
      if (this.view !== 'dawn' || !this.plan) throw Error('Сначала проверь расчёт.');
      const selected = new Set(this.plan.costs.filter((c, i) => this.checked('dawn' + i)).map((c) => c.id));
      let message;
      try {
        message = await endNight(this.plan, selected, playingActors);
      } catch (e) {
        this.paint();
        throw e;
      }
      this.view = 'party';
      this.plan = null;
      return message;
    }
    if (op !== 'date' && this.get('date') && this.val('date') !== night)
      throw Error('Сначала нажми «Задать ночь».');
    if (
      ['start', 'drink', 'finish', 'soulRoll', 'rite', 'sleep', 'wake', 'wakeRoll', 'stop'].includes(op) &&
      book().night &&
      book().night !== night
    )
      throw Error('Игровая дата изменилась. Обнови окно.');
    const t = this.by(this.val('target')),
      e = effects(a).find((x) => x.id === v);
    switch (op) {
      case 'xp':
      case 'select':
        this.scene = this.by(v);
        this.mode = '';
        this.dest = '';
        if (op === 'xp') this.view = 'xp';
        return;
      case 'previewNight':
        this.excluded = new Set();
        this.previousView = this.view;
        this.view = 'dawn';
        return 'Проверь список перед переходом.';
      case 'date':
        return writeBook((db) => {
          if (db.night && db.night !== night) throw Error('Игровая дата изменилась. Обнови окно.');
          db.night = datePlus(this.val('date'));
        });
      case 'approve':
        return approveXP(a, +v);
      case 'grant':
        return grantXP(a, this.val('award'), this.val('why'));
      case 'refund':
        return confirm('Снять купленную точку и вернуть опыт?') ? refundXP(a) : false;
      case 'undo':
        return confirm('Отменить последнее изменение ресурсов или здоровья?') ? undo(a) : false;
      case 'restore':
        return confirm(
          'Заменить характеристики, кровь, Волю, дисциплины, факты биографии и достоинства данными резервной копии?'
        )
          ? serialize(a, () => restoreSnapshot(a))
          : false;
      case 'secret':
        return dieText(await privateRoll(this.val('dice'), this.val('diff')));
      case 'toggle':
        return a.toggleStatusEffect(this.val('condition'), {
          active: !a.statuses.has(this.val('condition')),
        });
      case 'drink':
        return writeBook((db) => {
          bond(db, a, t, night);
          if (this.checked('mutual')) bond(db, t, a, night);
        });
      case 'contact': {
        const original = this.db.bonds[+v];
        return writeBook((db) => {
          const b = db.bonds[+v];
          if (JSON.stringify(original) !== JSON.stringify(b) || (db.night && db.night !== night))
            throw Error('Обнови список связей.');
          markContact(b, this.by(b.from), night);
        });
      }
      case 'reduce':
      case 'removeBond': {
        const b = this.db.bonds[+v];
        if (!confirm(op === 'reduce' ? 'Снизить уровень на одну ступень?' : 'Удалить запись о связи?'))
          return false;
        return writeBook((db) => {
          if (JSON.stringify(b) !== JSON.stringify(db.bonds[+v])) throw Error('Обнови список связей.');
          if (op === 'reduce') bond(db, this.by(b.from), this.by(b.to), night, 'reduce');
          else db.bonds.splice(+v, 1);
        });
      }
      case 'rite':
        return writeBook((db) => rite(db, [a, ...this.choices('pack')], night));
      case 'sleep':
        return torpor(a, true, night, this.val('until'), this.val('cause'));
      case 'wake':
        return confirm('Снять торпор? Ранения останутся.') ? torpor(a, false, night) : false;
      case 'wakeRoll':
        return dieText(await tryWake(a, night));
      case 'start':
        return writeBook((db) => startSoul(db, a, t));
      case 'soulRoll': {
        let r;
        await writeBook(async (db) => {
          await soulRoll(db, a);
          r = db.souls[a.uuid].rounds.at(-1);
        });
        return dieText(r);
      }
      case 'stop':
        return confirm('Прервать попытку без изменения листов?')
          ? writeBook((db) => {
              db.souls[a.uuid].running = false;
            })
          : false;
      case 'finish':
        return confirm('Применить выбранное поколение и рейтинг пути к ' + a.name + '?')
          ? writeBook((db) =>
              finishSoul(db, a, night, +this.val('generation'), +this.val('morality'), this.val('aura'))
            )
          : false;
      case 'clear':
        return dismiss(a, v);
      case 'spirit':
        this.by(v).sheet.render(true);
        this.close();
        return;
      case 'grab':
        return armAction(a, v, this.by(this.val('grabTarget')));
      case 'hitArm':
        return e.hp === 1 ? dismiss(a, v) : saveEffect(a, { ...e, hp: e.hp - 1 });
      case 'advance':
        return advanceRitual(a, e, this.val('elapsed'));
      case 'apply': {
        const o = Object.fromEntries(
          [
            'rounds',
            'hits',
            'attr',
            'item',
            'radius',
            'amount',
            'type',
            'minutes',
            'duration',
            'diff',
            'note',
          ].map((k) => [k, this.val(k)])
        );
        Object.assign(o, {
          rounds: o.rounds || 0,
          hits: o.hits || 0,
          delta: +this.val('delta'),
          prior: this.checked('prior'),
          resist: this.checked('resist'),
          spirit: t,
        });
        if (
          !confirm(
            'Применить «' +
              modes[this.val('mode')][0] +
              '»? ' +
              (o.prior ? 'Без повторной оплаты.' : 'Будет учтена стоимость силы.')
          )
        )
          return false;
        return resolvePower(a, this.val('mode'), this.choices('target'), o);
      }
    }
  }
}
export function openChronicle(actor, tab) {
  panel?.close();
  try {
    panel = new Chronicle(actor, tab);
    panel.open();
  } catch (e) {
    ui.notifications.error(e.message);
  }
}
export function installChronicle() {
  game.vtm.openChronicle = openChronicle;
  function refresh() {
    if (!panel || panel.busy) return;
    clearTimeout(panel.timer);
    panel.timer = setTimeout(() => {
      if (!panel || panel.busy) return;
      if (
        panel.view === 'party' &&
        !panel.el.querySelector('input:focus,select:focus') &&
        !panel.el.dataset.dirty
      )
        panel.paint(true);
      else {
        panel.msg = 'Данные изменились. Нажми «Обновить», чтобы увидеть новые значения.';
        panel.notice();
      }
    }, 160);
  }
  Hooks.on('renderActorDirectory', (_app, html) => {
    const root = html?.querySelector ? html : html?.[0];
    const head = root?.querySelector?.('.directory-header');
    if (!game.user.isGM || !head || head.querySelector('.bo-keeper')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bo-keeper';
    b.textContent = 'Панель Рассказчика';
    b.onclick = () => openChronicle();
    head.append(b);
  });
  for (const name of ['updateActor', 'createActor', 'deleteActor', 'updateJournalEntry', 'updateItem'])
    Hooks.on(name, refresh);
  Hooks.on('createCombatant', (c) => {
    if (
      game.user.isGM &&
      game.users.activeGM?.id === game.user.id &&
      c.actor &&
      (flag(c.actor, 'torpor')?.active || c.actor.system.health?.levels?.incapacitated)
    )
      serialize(c.actor, () => syncCondition(c.actor, c.token)).catch(console.error);
  });
  Hooks.on('updateCombat', (c, d) => {
    if ('round' in d) expire(c).catch(console.error);
  });
  Hooks.on('deleteCombat', (c) => expire(c, true).catch(console.error));
  Hooks.on('updateActor', (a, d) => {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id || !d.system?.health) return;
    const c = game.combat?.combatants?.find((x) => x.actor === a);
    if (
      !a.system.health?.levels?.incapacitated &&
      !a.statuses?.has('vtm-incapacitated') &&
      !c?.getFlag(NS, 'autoDefeat')
    )
      return;
    serialize(a, () => syncCondition(a)).catch(console.error);
  });
}
