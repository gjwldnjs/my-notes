// 월별 캘린더: 일정(반복 포함) + 공휴일 + 그날의 업무일지·일기·영양제 표시
import { h, icon, iconBtn, ymd, pad, WD } from './dom.js';
import * as S from './store.js';
import { state } from './store.js';
import { holidayOf, observancesOf } from './holidays.js';
import * as Gcal from './gcal.js';

export const COLORS = ['green', 'blue', 'red', 'yellow', 'purple'];
const COLOR_NAME = { green: '초록', blue: '파랑', red: '빨강', yellow: '노랑', purple: '보라' };
export const REPEAT = { none: '반복 안 함', daily: '매일', weekly: '매주', monthly: '매달', yearly: '매년' };

export const parseKey = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, k) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + k);
const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);

// 일정 하나가 s(시작일)에 시작하는 회차가 있는지
function startsOn(ev, s, sk) {
  if (sk < ev.date || (ev.skip || []).includes(sk)) return false;
  if (ev.until && ev.repeat && ev.repeat !== 'none' && sk > ev.until) return false; // 반복 끝난 뒤
  const o = parseKey(ev.date);
  switch (ev.repeat) {
    case 'daily': return true;
    case 'weekly': return dayDiff(ev.date, sk) % 7 === 0;
    case 'monthly': return s.getDate() === o.getDate();
    case 'yearly': return s.getDate() === o.getDate() && s.getMonth() === o.getMonth();
    default: return sk === ev.date;
  }
}

// 그날(YYYY-MM-DD)에 걸치는 일정들. 여러 날 일정은 이어지는 날에도 나온다.
export function eventsOn(events, key) {
  const day = parseKey(key);
  const out = [];
  for (const ev of events || []) {
    const span = ev.end && ev.end > ev.date ? dayDiff(ev.date, ev.end) : 0;
    for (let k = 0; k <= span; k++) {
      const s = addDays(day, -k);
      const sk = ymd(s);
      if (startsOn(ev, s, sk)) { out.push({ ev, first: k === 0, startKey: sk }); break; }
    }
  }
  return out.sort((a, b) => (a.ev.time || '').localeCompare(b.ev.time || '') || (a.ev.title || '').localeCompare(b.ev.title || '', 'ko'));
}

// 보고 있는 달·고른 날 (화면을 다시 그려도 유지)
const view = { month: null, sel: null };
export function calGoto(key) { view.sel = key; view.month = key.slice(0, 7); }
export const calMonth = () => view.month || ymd(new Date()).slice(0, 7); // 지금 보고 있는 달 'YYYY-MM'

// 그날 업무일지·일기 메모 (없으면 null)
function dailyNode(folderKey, key) {
  const id = `${state.settings[folderKey]}~${key}`;
  const n = S.get(id);
  return n && !S.inTrash(id) ? n : null;
}
// 템플릿만 있고 아직 손대지 않은 메모는 "쓴 날"로 치지 않는다 (템플릿 메모는 시각이 1)
const written = (n) => !!n && n.contentAt > 1;

function suppStatus(key) {
  const n = S.get(state.settings.suppNote);
  const items = (n?.data?.items || []).filter((it) => it.active !== false);
  if (!n || S.inTrash(n.id) || !items.length) return null;
  const log = new Set(n.data.log?.[key] || []);
  return { done: items.filter((it) => log.has(it.id)).length, total: items.length };
}

// 글 속의 시간 표현 읽기: '17시' '18시반' '18시 30분' '22시 22분' '오전 11시 20분' '오후3시반' '18:30'
// 오전·새벽·아침 → 그대로, 오후·저녁·밤 → 12를 더한다. 표시가 없으면 적힌 숫자 그대로(0~23시).
const TIME_RE = /(오전|오후|새벽|아침|저녁|밤|am|pm)?\s*(?<!\d)(\d{1,2})\s*(?::\s*(\d{2})(?!\d)|시\s*(반|(\d{1,2})\s*분)?)\s*(am|pm)?/i;
export function parseTime(text) {
  const m = TIME_RE.exec(text || '');
  if (!m) return null;
  let hr = +m[2];
  const min = m[3] != null ? +m[3] : m[4] === '반' ? 30 : m[5] != null ? +m[5] : 0;
  if (hr > 23 || min > 59) return null;
  const mer = (m[1] || m[6] || '').toLowerCase();
  if (/오후|저녁|pm/.test(mer) && hr < 12) hr += 12;
  if (/밤/.test(mer)) hr = hr === 12 ? 0 : hr < 12 ? hr + 12 : hr; // 밤 12시 = 0시
  if (/오전|새벽|아침|am/.test(mer) && hr === 12) hr = 0;
  const p2 = (x) => String(x).padStart(2, '0');
  // 제목에서 시간 글자는 빼고, 바로 뒤에 붙은 '에'·'부터'도 함께 뗀다
  const rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length).replace(/^\s*(에|부터)(\s|$)/, ' ')).replace(/\s{2,}/g, ' ').trim();
  return { time: `${p2(hr)}:${p2(min)}`, rest };
}

export function calEl(n, { openDaily, openSupp, onMonth }) {
  const root = h('div', { class: 'cal' });
  let shownMonth = null; // 달이 바뀔 때만 onMonth 를 부른다
  let editing = null; // { id } 고치는 중 (새 일정이면 id: null)
  let confirmDel = null; // 반복 일정 삭제 방법 묻는 중인 id

  const events = () => S.get(n.id)?.data?.events || [];
  const save = (fn) => {
    const d = structuredClone(S.get(n.id)?.data || {});
    d.events ||= [];
    fn(d);
    S.setData(n.id, d);
    Gcal.schedule();
  };
  // 지우기: 구글 짝이 있으면 구글에서도 지우도록 적어 둔다
  const remove = (d, id) => {
    Gcal.noteDelete(d, d.events.find((e) => e.id === id));
    d.events = d.events.filter((e) => e.id !== id);
  };

  // 구글 캘린더 상태 버튼 (상태가 바뀌면 이 버튼만 다시 그린다)
  const gBtn = h('button', { type: 'button', class: 'btn sm gcal-btn' });
  const paintG = () => {
    const st = Gcal.getStatus();
    let label, cls = '', tip = '';
    if (!Gcal.isOn()) label = '구글 캘린더 연결';
    else if (st.busy) label = '구글 맞추는 중…';
    else if (!Gcal.hasToken() || st.error === 'auth') { label = '구글 다시 연결'; cls = 'warn'; tip = '구글 연결은 1시간마다 다시 눌러야 해요'; }
    else if (st.error) { label = '구글 오류'; cls = 'warn'; tip = st.error; }
    else { const t = st.at ? new Date(st.at) : null; label = t ? `구글 ✓ ${pad(t.getHours())}:${pad(t.getMinutes())}` : '구글 ✓'; tip = `${Gcal.email()} · 누르면 지금 맞추기`; }
    gBtn.className = `btn sm gcal-btn ${cls}`;
    gBtn.title = tip;
    gBtn.replaceChildren(icon('sync'), label);
  };
  gBtn.onclick = async () => {
    if (Gcal.getStatus().busy) return;
    if (!Gcal.isOn() || !Gcal.hasToken() || Gcal.getStatus().error === 'auth') {
      try { await Gcal.connect(); } catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code || '')) alert('구글 연결에 실패했어요: ' + (e.message || e)); paintG(); return; }
    }
    await Gcal.sync();
    if (Gcal.getStatus().error && Gcal.getStatus().error !== 'auth') alert('구글 동기화 오류: ' + Gcal.getStatus().error);
  };
  Gcal.onStatus(() => { if (gBtn.isConnected) paintG(); });

  function marks(key) {
    const out = [];
    if (written(dailyNode('workFolder', key))) out.push('work');
    if (written(dailyNode('diaryFolder', key))) out.push('diary');
    const sp = suppStatus(key);
    if (sp && sp.done === sp.total) out.push('supp');
    return out;
  }

  function paint() {
    const today = ymd(new Date());
    view.sel ||= today;
    view.month ||= view.sel.slice(0, 7);
    const [y, m] = view.month.split('-').map(Number);
    if (view.month !== shownMonth) { shownMonth = view.month; onMonth?.(view.month); }
    const first = new Date(y, m - 1, 1);
    const days = new Date(y, m, 0).getDate();
    const weeks = Math.ceil((first.getDay() + days) / 7);
    const evs = events();

    const cells = [];
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(y, m - 1, 1 - first.getDay() + i);
      const key = ymd(d);
      const hol = holidayOf(key);
      const obs = observancesOf(key, state.settings.showDays);
      const list = eventsOn(evs, key);
      const mk = marks(key);
      cells.push(h('button', {
        type: 'button',
        class: `cal-cell ${d.getMonth() !== m - 1 ? 'out' : ''} ${key === today ? 'today' : ''} ${key === view.sel ? 'sel' : ''} ${d.getDay() === 0 || hol ? 'sun' : d.getDay() === 6 ? 'sat' : ''}`,
        'aria-label': `${d.getMonth() + 1}월 ${d.getDate()}일${hol ? ' ' + hol : ''}${list.length ? ` 일정 ${list.length}개` : ''}`,
        onclick: () => { view.sel = key; view.month = key.slice(0, 7); editing = null; confirmDel = null; paint(); },
      },
      h('span', { class: 'cal-top' }, h('span', { class: 'dn' }, d.getDate()), hol ? h('span', { class: 'hn' }, hol) : null,
        ...obs.map((o) => h('span', { class: 'hn on', title: o.name }, o.name))),
      h('span', { class: 'evs' },
        list.slice(0, 3).map((o) => h('span', { class: `ev c-${o.ev.color || 'green'} ${o.first ? '' : 'cont'}` },
          h('span', { class: 'ev-t' }, o.first && o.ev.time ? `${o.ev.time} ` : '', o.ev.title || '(제목 없음)'))),
        list.length > 3 ? h('span', { class: 'more-ev' }, `+${list.length - 3}`) : null),
      mk.length ? h('span', { class: 'marks' }, mk.map((x) => h('span', { class: `mk mk-${x}` }))) : null));
    }

    const shift = (k) => {
      const dt = new Date(y, m - 1 + k, 1);
      view.month = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
      paint();
    };
    root.replaceChildren(
      h('div', { class: 'cal-head' },
        iconBtn('back', '이전 달', () => shift(-1)),
        h('h3', {}, `${y}년 ${m}월`),
        iconBtn('chev', '다음 달', () => shift(1)),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { calGoto(today); editing = null; paint(); } }, '오늘'),
        (paintG(), gBtn)),
      h('div', { class: 'cal-wrap' },
        h('div', { class: 'cal-grid' },
          WD.map((w, i) => h('div', { class: `cal-wd ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}` }, w)),
          cells),
        dayPanel()),
      h('div', { class: 'cal-legend' },
        h('span', {}, h('span', { class: 'mk mk-work' }), '업무일지'),
        h('span', {}, h('span', { class: 'mk mk-diary' }), '일기'),
        h('span', {}, h('span', { class: 'mk mk-supp' }), '영양제 다 먹음')));
    if (editing) root.querySelector('.ev-form .in')?.focus();
  }

  // 휴대폰: 일정 입력 칸이 닫히면 그만큼 아래의 'O월 메모'가 올라와 화면이 메모 쪽으로 넘어간 것처럼 보인다.
  // 저장·취소 뒤에는 그날 일정 칸 아래 끝이 화면 아래 끝에 오도록 맞춰 캘린더와 일정이 보이게 둔다 (키보드가 내려간 뒤 한 번 더)
  function settle() {
    if (!matchMedia('(max-width: 760px)').matches) return;
    document.activeElement?.blur?.();
    const fit = () => {
      const panel = root.querySelector('.cal-day');
      const sc = root.closest('#editor');
      if (!panel || !sc) return;
      const vv = window.visualViewport;
      const s = sc.getBoundingClientRect(), r = panel.getBoundingClientRect();
      const top = Math.max(s.top, vv ? vv.offsetTop : 0);
      const bottom = Math.min(s.bottom, vv ? vv.offsetTop + vv.height : innerHeight);
      // 일정 칸이 화면보다 길면 위쪽(날짜 제목)이 보이게
      const dy = r.bottom - r.top > bottom - top ? r.top - top : r.bottom - bottom;
      if (Math.abs(dy) > 1) sc.scrollTop += dy;
    };
    requestAnimationFrame(fit);
    const vv = window.visualViewport;
    if (vv) { vv.addEventListener('resize', fit); setTimeout(() => vv.removeEventListener('resize', fit), 1000); }
  }

  function dayPanel() {
    const key = view.sel;
    const d = parseKey(key);
    const hol = holidayOf(key);
    const obs = observancesOf(key, state.settings.showDays);
    const list = eventsOn(events(), key);
    const panel = h('aside', { class: 'cal-day' },
      h('div', { class: 'cal-day-h' },
        h('h3', {}, `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`),
        hol ? h('span', { class: 'hol-badge' }, hol) : null,
        ...obs.map((o) => h('span', { class: 'hol-badge on' }, o.name))));
    if (list.length) panel.append(h('ul', { class: 'ev-list' }, list.map((o) => evRow(o, key))));
    else if (!editing) panel.append(h('p', { class: 'muted small' }, '일정이 없어요.'));
    if (editing) panel.append(evForm(key));
    else panel.append(h('button', { type: 'button', class: 'btn sm add-ev', onclick: () => { editing = { id: null }; confirmDel = null; paint(); } }, icon('plus'), '일정 추가'));

    const w = dailyNode('workFolder', key), di = dailyNode('diaryFolder', key);
    const sp = suppStatus(key);
    panel.append(h('div', { class: 'day-links' },
      h('div', { class: 'small muted' }, '이날 기록'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: `btn sm ${w ? 'has' : ''}`, onclick: () => openDaily('work', d) }, icon('brief'), w ? '업무일지 보기' : '업무일지 쓰기'),
        h('button', { type: 'button', class: `btn sm ${di ? 'has' : ''}`, onclick: () => openDaily('diary', d) }, icon('book'), di ? '일기 보기' : '일기 쓰기'),
        sp ? h('button', { type: 'button', class: `btn sm ${sp.done === sp.total ? 'has' : ''}`, onclick: openSupp }, icon('pill'), `영양제 ${sp.done}/${sp.total}`) : null)));
    return panel;
  }

  function evRow(o, key) {
    const ev = o.ev;
    const repeat = ev.repeat && ev.repeat !== 'none';
    const range = ev.end ? `${ev.date.slice(5).replace('-', '/')}~${ev.end.slice(5).replace('-', '/')}` : '';
    const md = (k) => k.slice(0, 4) === ymd(new Date()).slice(0, 4) ? `${+k.slice(5, 7)}/${+k.slice(8)}` : `${k.slice(0, 4)}/${+k.slice(5, 7)}/${+k.slice(8)}`;
    const repText = repeat ? REPEAT[ev.repeat] + (ev.until ? ` (${md(ev.until)}까지)` : '') : '';
    const li = h('li', { class: `ev-row c-${ev.color || 'green'}` },
      h('span', { class: 'bar' }),
      h('div', { class: 'grow' },
        h('div', { class: 'ev-title' }, ev.time ? h('span', { class: 'ev-time' }, ev.time) : null, ev.title || '(제목 없음)'),
        (repeat || range || ev.memo || ev.gRule) ? h('div', { class: 'small muted' }, [repText, ev.gRule ? '구글의 특별한 반복 일정 (앱에는 첫 회만 보여요)' : '', range, ev.memo || ''].filter(Boolean).join(' · ')) : null),
      iconBtn('edit', '고치기', () => { editing = { id: ev.id }; confirmDel = null; paint(); }),
      iconBtn('trash', '삭제', () => {
        if (repeat) { confirmDel = ev.id; paint(); return; }
        save((d) => remove(d, ev.id));
        paint();
      }, 'danger'));
    if (confirmDel !== ev.id) return li;
    return h('li', { class: 'ev-confirm' }, li,
      h('div', { class: 'row' },
        h('span', { class: 'small' }, '반복 일정이에요.'),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { save((d) => { const e = d.events.find((x) => x.id === ev.id); e.skip = [...new Set([...(e.skip || []), o.startKey])]; e.mt = Date.now(); }); confirmDel = null; paint(); } }, '이 날만 삭제'),
        o.startKey > ev.date ? h('button', { type: 'button', class: 'btn sm', onclick: () => {
          // 이날부터 뒤는 모두 지우기 = 반복을 전날에서 끝내기
          save((d) => { const e = d.events.find((x) => x.id === ev.id); e.until = ymd(addDays(parseKey(o.startKey), -1)); e.mt = Date.now(); });
          confirmDel = null; paint();
        } }, '이날부터 삭제') : null,
        h('button', { type: 'button', class: 'btn sm danger', onclick: () => { save((d) => remove(d, ev.id)); confirmDel = null; paint(); } }, '전체 삭제'),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { confirmDel = null; paint(); } }, '취소')));
  }

  function evForm(key) {
    const ev = editing.id ? events().find((e) => e.id === editing.id) : null;
    const v = { title: '', date: key, end: '', time: '', repeat: 'none', until: '', color: 'green', memo: '', ...(ev || {}) };
    const title = h('input', { class: 'in', placeholder: '일정 이름 (예: 회의 18시반)', value: v.title });
    const date = h('input', { class: 'in', type: 'date', value: v.date });
    const end = h('input', { class: 'in', type: 'date', value: v.end || '' });
    // 시간: 시(없음·0~23시) + 분(10분 단위) 고르기. 예전에 다른 분으로 저장된 값(22:22 등)은 그 분도 보기에 넣어 준다
    const [h0, m0] = (v.time || '').split(':');
    const mins = [...new Set([0, 10, 20, 30, 40, 50, ...(m0 != null && !isNaN(+m0) ? [+m0] : [])])].sort((a, b) => a - b);
    const hourSel = h('select', { class: 'in', 'aria-label': '시' },
      h('option', { value: '', selected: h0 == null || h0 === '' || null }, '시간 없음'),
      ...Array.from({ length: 24 }, (_, i) => h('option', { value: String(i).padStart(2, '0'), selected: h0 === String(i).padStart(2, '0') || null }, `${i}시`)));
    const minSel = h('select', { class: 'in', 'aria-label': '분' },
      mins.map((mm) => h('option', { value: String(mm).padStart(2, '0'), selected: (m0 ?? '00') === String(mm).padStart(2, '0') || null }, `${String(mm).padStart(2, '0')}분`)));
    const time = {
      get value() { return hourSel.value === '' ? '' : `${hourSel.value}:${minSel.value}`; },
      set value(t) {
        const [hh, mm] = (t || '').split(':');
        hourSel.value = hh ?? '';
        if (mm != null && ![...minSel.options].some((o) => o.value === mm)) minSel.append(h('option', { value: mm }, `${mm}분`));
        minSel.value = mm ?? '00';
      },
    };
    const timeBox = h('div', { class: 'time-sel' }, hourSel, minSel);
    // 제목에 '18시반' '오후3시' 처럼 적으면 시간 칸에 바로 넣어 준다 (제목에서는 저장할 때 빠진다)
    const hint = h('p', { class: 'small muted time-hint', hidden: true });
    let fromTitle = null;
    const scanTitle = () => {
      const p = parseTime(title.value);
      if (p) { time.value = p.time; fromTitle = p.rest ? p : null; hint.textContent = `시간 ${p.time} 으로 넣었어요` + (p.rest ? ` · 제목은 "${p.rest}"` : ''); hint.hidden = false; }
      else { fromTitle = null; hint.hidden = true; }
    };
    title.addEventListener('input', scanTitle);
    const rep = h('select', { class: 'in' }, Object.entries(REPEAT).map(([k, l]) => h('option', { value: k, selected: k === v.repeat || null }, l)));
    // 반복 끝: 고른 날까지 반복 (비우면 계속). 반복을 고를 때만 보인다
    const until = h('input', { class: 'in', type: 'date', value: v.until || '', min: v.date });
    const untilClear = h('button', { type: 'button', class: 'btn sm', onclick: () => { until.value = ''; } }, '계속 반복');
    const untilRow = h('label', { class: 'until-row' }, h('span', {}, '언제까지 반복 (비우면 계속)'), h('div', { class: 'until-box' }, until, untilClear));
    const syncUntil = () => { untilRow.hidden = rep.value === 'none'; until.min = date.value; };
    rep.addEventListener('change', syncUntil);
    date.addEventListener('change', syncUntil);
    syncUntil();
    let color = v.color;
    const sw = h('div', { class: 'swatches' }, COLORS.map((c) => h('button', {
      type: 'button', class: `sw c-${c} ${c === color ? 'on' : ''}`, title: COLOR_NAME[c], 'aria-label': COLOR_NAME[c],
      onclick: (e) => { color = c; sw.querySelectorAll('.sw').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); },
    })));
    const memo = h('input', { class: 'in', placeholder: '메모 (선택)', value: v.memo || '' });
    const submit = () => {
      scanTitle();
      const t = (fromTitle ? fromTitle.rest : title.value).trim();
      if (!t) { title.focus(); return; }
      if (!date.value) { date.focus(); return; }
      if (rep.value !== 'none' && until.value && until.value < date.value) { until.focus(); return; }
      const rec = { title: t, date: date.value, end: end.value && end.value > date.value ? end.value : '', time: time.value, repeat: rep.value, until: rep.value !== 'none' ? until.value : '', color, memo: memo.value.trim(), mt: Date.now() };
      if (ev && rec.repeat !== 'none') rec.gRule = null; // 앱에서 반복을 새로 고르면 구글의 원래 규칙 대신 이것으로
      save((d) => {
        const cur = ev && d.events.find((e) => e.id === ev.id);
        if (cur) Object.assign(cur, rec);
        else d.events.push({ id: S.uid(), ...rec, skip: [] });
      });
      editing = null;
      calGoto(rec.date);
      paint();
      settle();
    };
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
    return h('div', { class: 'ev-form' },
      title, hint,
      h('div', { class: 'row2' }, h('label', {}, h('span', {}, '날짜'), date), h('label', {}, h('span', {}, '끝나는 날 (여러 날일 때)'), end)),
      h('div', { class: 'row2' }, h('label', {}, h('span', {}, '시간 (선택)'), timeBox), h('label', {}, h('span', {}, '반복'), rep)),
      untilRow,
      sw,
      memo,
      ev && ev.repeat !== 'none' ? h('p', { class: 'small muted' }, '반복 일정을 고치면 모든 회차가 함께 바뀌어요.') : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn primary sm', onclick: submit }, ev ? '저장' : '추가'),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { editing = null; paint(); settle(); } }, '취소')));
  }

  paint();
  root.repaint = () => { if (!editing) paint(); };
  return root;
}
