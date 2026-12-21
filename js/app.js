/* ================= 年会抽奖系统 v2 =================
   核心原则：
   1. 名额硬上限：本轮人数 = min(输入, 该奖剩余名额, 当前可抽人数)，绝不超发。
   2. 出局由历史 + 每个奖项的 eliminate 配置推导，不存可变标记：
      某人出局 <=> 他中过任意一个「中奖后出局」奖项。
   3. 改规则 / 重抽 / 撤销 / 清空后，奖池即时重算，永远一致。
*/
'use strict';

const KEY = 'annual_lucky_draw_v2';
const OLD_KEY = 'annual_lucky_draw_v1';

const DEFAULT_STATE = {
  people: [],      // { id, name, dept }
  prizes: [
    { id: 'p1', name: '一等奖', count: 1, eliminate: true,  paused: false },
    { id: 'p2', name: '二等奖', count: 3, eliminate: true,  paused: false },
    { id: 'p3', name: '三等奖', count: 6, eliminate: true,  paused: false },
    { id: 'p4', name: '幸运奖', count: 10, eliminate: false, paused: false },
  ],
  history: [],     // { id, prizeId, prizeName, eliminate, people:[{id,name,dept}], time }
  currentPrizeId: 'p1',
};

let state = load();
let rolling = false;
let rollTimer = null;
let lastRecordId = null;
let confirmCb = null;
let useGlobe = true;      // 3D 开关，存于 localStorage
let globeReady = false;
let currentShownIds = []; // 滚动时屏幕上的候选（2D 与 3D 共用同一批）

/* ---------- 工具 ---------- */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function $(sel) { return document.querySelector(sel); }
function $$(sel) { return Array.from(document.querySelectorAll(sel)); }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw));
    const old = localStorage.getItem(OLD_KEY);
    if (old) return migrateV1(JSON.parse(old));
  } catch (e) { /* ignore */ }
  return clone(DEFAULT_STATE);
}
function normalize(s) {
  const d = clone(DEFAULT_STATE);
  const out = Object.assign({}, d, s || {});
  out.people = Array.isArray(out.people) ? out.people : [];
  out.prizes = Array.isArray(out.prizes) ? out.prizes : d.prizes;
  out.history = Array.isArray(out.history) ? out.history : [];
  out.prizes = out.prizes.map(p => Object.assign({
    eliminate: true, paused: false,
  }, p));
  out.history = out.history.map(h => Object.assign({ eliminate: true, people: [] }, h));
  if (!out.currentPrizeId) out.currentPrizeId = out.prizes[0]?.id || '';
  return out;
}
function migrateV1(old) {
  const s = clone(DEFAULT_STATE);
  s.prizes = (old.prizes || s.prizes).map(p => ({
    id: p.id, name: p.name, count: p.count,
    eliminate: old.noRepeat !== false, // 旧版全局不重复 => 迁移为各奖项出局
    paused: false,
  }));
  s.people = (old.people || []).map(p => ({ id: p.id, name: p.name, dept: p.dept || '' }));
  s.history = (old.history || []).map(h => {
    const prize = s.prizes.find(p => p.id === h.prizeId);
    return {
      id: h.id, prizeId: h.prizeId, prizeName: h.prizeName,
      eliminate: prize ? prize.eliminate : true,
      people: (h.people || []).map(p => ({ id: p.id, name: p.name, dept: p.dept || '' })),
      time: h.time,
    };
  });
  s.currentPrizeId = old.currentPrizeId || s.prizes[0]?.id || '';
  return s;
}
function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
  const el = $('#save-status');
  el.textContent = '已保存 ✓';
  clearTimeout(save._t);
  save._t = setTimeout(() => { el.textContent = ''; }, 1500);
}
function toast(msg) {
  const el = $('#import-msg');
  el.textContent = msg;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.textContent = ''; }, 3500);
}
function confirmBox(title, text, cb) {
  $('#modal-title').textContent = title;
  $('#modal-text').textContent = text;
  confirmCb = cb;
  $('#modal-mask').classList.add('show');
}

/* ---------- 推导（唯一事实来源：history + prizes.eliminate） ---------- */
function prizeById(id) { return state.prizes.find(p => p.id === id); }
function activePrizes() { return state.prizes.filter(p => !p.paused); }
function drawnCount(prizeId) {
  return state.history.filter(h => h.prizeId === prizeId).reduce((n, h) => n + h.people.length, 0);
}
function remaining(prizeId) {
  const p = prizeById(prizeId);
  return p ? Math.max(0, p.count - drawnCount(prizeId)) : 0;
}
function outIds() {
  const s = new Set();
  state.history.forEach(h => { if (h.eliminate) h.people.forEach(p => s.add(p.id)); });
  return s;
}
function wonIds() {
  const s = new Set();
  state.history.forEach(h => h.people.forEach(p => s.add(p.id)));
  return s;
}
function eligiblePool() {
  const out = outIds();
  return state.people.filter(p => !out.has(p.id));
}
function currentPrize() {
  let p = prizeById(state.currentPrizeId);
  if (!p || p.paused) {
    p = activePrizes()[0];
    if (p) state.currentPrizeId = p.id;
  }
  return p;
}
function syncHistoryRule(prizeId, eliminate) {
  state.history.forEach(h => { if (h.prizeId === prizeId) h.eliminate = eliminate; });
}

/* ================= 抽奖现场 ================= */
function renderStage() {
  const prize = currentPrize();
  $('#stage-prize').textContent = prize ? prize.name : '未设置奖项';

  const pool = eligiblePool();
  const out = outIds();
  const rem = prize ? remaining(prize.id) : 0;

  $('#stat-people').textContent = state.people.length;
  $('#stat-out').textContent = out.size;
  $('#stat-left').textContent = pool.length;

  // 奖项下拉只显示未暂停的
  const sel = $('#control-prize');
  const active = activePrizes();
  sel.innerHTML = active.map(p => {
    const r = remaining(p.id);
    return `<option value="${p.id}">${esc(p.name)} · 剩${r}/${p.count}${r === 0 ? '（已满）' : ''}</option>`;
  }).join('') || '<option value="">无可抽奖项</option>';
  sel.value = prize ? prize.id : '';
  sel.disabled = rolling;

  const rule = $('#control-rule');
  if (prize) {
    rule.textContent = prize.eliminate
      ? '🔒 出局模式：本奖中奖者将从后续所有奖池移除'
      : '🔓 保留模式：本奖中奖者仍可参与后续奖项';
    rule.className = 'rule-line ' + (prize.eliminate ? 'out' : 'keep');
  } else {
    rule.textContent = '请到「奖项设置」启用至少一个奖项';
    rule.className = 'rule-line';
  }

  $('#control-remaining').textContent = prize ? `${rem} / ${prize.count}` : '—';

  const cap = Math.min(rem, pool.length);
  $('#control-count').max = Math.max(1, cap);
  $('#cap-hint').textContent = prize
    ? (cap === 0 ? '名额已满或奖池为空，无法继续抽取' : `本轮最多 ${cap} 人（剩余名额与可抽人数取小）`)
    : '';
  let n = parseInt($('#control-count').value, 10) || 1;
  if (cap > 0 && n > cap) { n = cap; $('#control-count').value = n; }

  renderRecent();
}

function renderRecent() {
  const box = $('#recent-list');
  const items = state.history.slice(-8).reverse();
  if (!items.length) {
    box.innerHTML = '<p class="empty-text">还没有中奖记录，开始第一抽吧 ✨</p>';
    return;
  }
  box.innerHTML = items.map(h => h.people.map(p =>
    `<div class="recent-chip"><span class="prize-tag">${esc(h.prizeName)}</span><span class="nm">${esc(p.name)}</span></div>`
  ).join('')).join('');
}

function startRoll() {
  if (rolling) return;
  const prize = currentPrize();
  if (!prize) { toast('请先在「奖项设置」启用奖项'); return; }

  const rem = remaining(prize.id);
  if (rem <= 0) { toast(`「${prize.name}」名额已抽完，请增加名额或换一个奖项`); return; }

  const pool = eligiblePool();
  if (!pool.length) { toast('奖池已空，没有可抽取的人'); return; }

  let n = parseInt($('#control-count').value, 10) || 1;
  const cap = Math.min(rem, pool.length);
  n = Math.max(1, Math.min(n, cap));
  $('#control-count').value = n;

  rolling = true;
  $('#btn-start').disabled = true;
  $('#btn-stop').disabled = false;
  $('#control-prize').disabled = true;
  $('#stage-kicker').textContent = '抽取中…';
  $('#stage-sub').textContent = '按空格键或点击停止，锁定幸运儿';
  $('#rolling-placeholder').style.display = 'none';
  $('#confetti').innerHTML = '';

  const globeOn = useGlobe && globeReady;
  currentShownIds = [];
  if (globeOn) {
    LuckyGlobe.setPeople(pool);   // 星球铺满当前可抽的人
    LuckyGlobe.spin(true);
    LuckyGlobe.show();
    $('#rolling-grid').innerHTML = '';
  }

  rollTimer = setInterval(() => {
    const picks = shuffle(pool.slice()).slice(0, n);
    currentShownIds = picks.map(p => p.id);
    if (globeOn) {
      LuckyGlobe.highlight(currentShownIds); // 星球上高亮本轮候选
    } else {
      $('#rolling-grid').innerHTML = picks.map(p =>
        `<div class="roll-card" data-id="${p.id}"><div class="name">${esc(p.name)}</div><div class="dept">${esc(p.dept || '')}</div></div>`
      ).join('');
    }
  }, 80);
}

function stopRoll() {
  if (!rolling) return;
  clearInterval(rollTimer);
  rolling = false;
  $('#btn-start').disabled = false;
  $('#btn-stop').disabled = true;
  $('#control-prize').disabled = false;

  const prize = currentPrize();
  // 3D 模式：停止旋转并隐藏星球，切回 2D 大卡片揭晓（可读性优先）
  if (useGlobe && globeReady) {
    LuckyGlobe.spin(false);
    LuckyGlobe.hide();
    $('#rolling-grid').innerHTML = currentShownIds.map(id => {
      const p = state.people.find(x => x.id === id);
      return p ? `<div class="roll-card" data-id="${p.id}"><div class="name">${esc(p.name)}</div><div class="dept">${esc(p.dept || '')}</div></div>` : '';
    }).join('');
  }

  // 揭晓的人 = 屏幕当前高亮/显示的人，与写入记录完全一致
  const shownIds = currentShownIds.length
    ? currentShownIds
    : $$('#rolling-grid .roll-card[data-id]').map(el => el.dataset.id);
  const winners = shownIds.map(id => state.people.find(p => p.id === id)).filter(Boolean);

  $$('#rolling-grid .roll-card').forEach(c => c.classList.add('revealed'));

  const rec = {
    id: uid(),
    prizeId: prize.id,
    prizeName: prize.name,
    eliminate: prize.eliminate,
    people: winners.map(p => ({ id: p.id, name: p.name, dept: p.dept || '' })),
    time: new Date().toLocaleString('zh-CN', { hour12: false }),
  };
  state.history.push(rec);
  lastRecordId = rec.id;

  $('#stage-kicker').textContent = '恭喜中奖';
  $('#stage-sub').textContent = `${prize.name} · ${winners.length} 位幸运儿${prize.eliminate ? ' · 已出局' : ' · 保留在奖池'}`;
  confetti();
  save();
  renderAll();
  $('#btn-redraw').disabled = false;
}

function resetStageIdle() {
  if (globeReady) { LuckyGlobe.spin(false); LuckyGlobe.hide(); }
  currentShownIds = [];
  $('#rolling-grid').innerHTML = '';
  $('#rolling-placeholder').style.display = 'block';
  $('#stage-kicker').textContent = '即将抽取';
  $('#stage-sub').textContent = '准备好了吗？点击开始，让好运滚动起来';
  $('#btn-redraw').disabled = true;
}

function redraw() {
  if (!lastRecordId) return;
  confirmBox('重抽上一轮', '将撤销最近一次抽奖结果，中奖者按当前规则重新回到奖池。确定吗？', () => {
    state.history = state.history.filter(h => h.id !== lastRecordId);
    lastRecordId = null;
    resetStageIdle();
    save();
    renderAll();
  });
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function confetti() {
  const box = $('#confetti');
  const colors = ['#f5b829','#e0432f','#ffd76a','#fff','#ff7a59'];
  for (let i = 0; i < 50; i++) {
    const c = document.createElement('i');
    c.className = 'confetti-piece';
    c.style.left = Math.random() * 100 + '%';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = (1.6 + Math.random() * 1.6) + 's';
    c.style.animationDelay = (Math.random() * .5) + 's';
    c.style.width = (6 + Math.random() * 6) + 'px';
    box.appendChild(c);
    setTimeout(() => c.remove(), 3600);
  }
}

/* ================= 奖项设置 ================= */
function renderPrizes() {
  const box = $('#prize-list');
  if (!state.prizes.length) {
    box.innerHTML = '<p class="empty-text">还没有奖项，点击右上角「新增奖项」</p>';
    return;
  }
  box.innerHTML = state.prizes.map((p, i) => {
    const drawn = drawnCount(p.id);
    const min = Math.max(1, drawn);
    return `<div class="prize-card ${p.paused ? 'paused' : ''}">
      <div class="prize-rank">${i + 1}</div>
      <div class="prize-main">
        <input class="prize-name" value="${esc(p.name)}" data-id="${p.id}" title="奖项名称" />
        <div class="num-stepper">名额 <input type="number" min="${min}" class="prize-count" data-id="${p.id}" value="${p.count}" title="奖项总名额" /></div>
        <span class="prize-progress">已抽 <b>${drawn}</b> / ${p.count}</span>
      </div>
      <label class="mode-toggle out" title="中奖者从后续奖池移除">
        <input type="checkbox" class="prize-eliminate" data-id="${p.id}" ${p.eliminate ? 'checked' : ''} />中奖后出局
      </label>
      <label class="mode-toggle" title="临时跳过该奖项，名单与记录保留">
        <input type="checkbox" class="prize-paused" data-id="${p.id}" ${p.paused ? 'checked' : ''} />暂停
      </label>
      <div class="prize-ops">
        <button class="icon-btn" data-op="up" data-id="${p.id}" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-op="down" data-id="${p.id}" title="下移" ${i === state.prizes.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn del" data-op="del" data-id="${p.id}" title="删除">🗑</button>
      </div>
    </div>`;
  }).join('');
}

/* ================= 名单管理 ================= */
function renderPeople() {
  const q = $('#people-search').value.trim().toLowerCase();
  const out = outIds();
  const won = wonIds();
  const list = state.people.filter(p => !q || p.name.toLowerCase().includes(q) || (p.dept || '').toLowerCase().includes(q));
  $('#people-count').textContent = `共 ${state.people.length} 人 · 可抽 ${eligiblePool().length} 人${q ? ` · 匹配 ${list.length}` : ''}`;
  $('#people-tbody').innerHTML = list.map((p, i) => {
    const status = out.has(p.id)
      ? '<span class="badge out" title="中过出局奖项，不再参与后续抽奖">已出局</span>'
      : won.has(p.id)
        ? '<span class="badge kept" title="中过保留类奖项，仍在奖池">已中奖·保留</span>'
        : '<span class="badge wait">待抽取</span>';
    return `<tr>
      <td style="color:#a2a6b0">${i + 1}</td>
      <td><b>${esc(p.name)}</b></td>
      <td>${esc(p.dept || '—')}</td>
      <td>${status}</td>
      <td><button class="row-del" data-del="${p.id}">删除</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="5" style="text-align:center;color:#a2a6b0;padding:30px">暂无名单，请在上方导入</td></tr>';
}

function importPeople() {
  const text = $('#import-text').value.trim();
  if (!text) { toast('请先粘贴名单'); return; }
  const append = $('#import-append').checked;
  const entries = [];
  const seen = new Set(append ? state.people.map(p => p.name + '|' + (p.dept || '')) : []);
  text.split(/\r?\n/).forEach(line => {
    line = line.trim();
    if (!line) return;
    let name, dept = '';
    if (/[,，\t]/.test(line)) {
      const parts = line.split(/[,，\t]/); name = parts[0].trim(); dept = parts.slice(1).join(' ').trim();
    } else if (/\s+/.test(line)) {
      const parts = line.split(/\s+/); name = parts[0].trim(); dept = parts.slice(1).join(' ').trim();
    } else name = line;
    if (!name) return;
    const key = name + '|' + dept;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ id: uid(), name, dept });
  });
  if (!entries.length) { toast('没有识别到有效的姓名'); return; }
  state.people = append ? state.people.concat(entries) : entries;
  if (!append) state.history = []; // 覆盖名单时清空历史，避免 id 对不上
  $('#import-text').value = '';
  save();
  renderAll();
  toast(`✅ 成功导入 ${entries.length} 人${append ? '（已追加，原有中奖状态保留）' : ''}`);
}

/* ================= 中奖记录 ================= */
function renderHistory() {
  const sel = $('#history-filter');
  const cur = sel.value || 'all';
  sel.innerHTML = '<option value="all">全部奖项</option>' + state.prizes.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  sel.value = cur;
  const filter = sel.value;
  const list = filter === 'all' ? state.history : state.history.filter(h => h.prizeId === filter);
  $('#history-count').textContent = `共 ${list.length} 条记录`;
  const rows = [];
  list.forEach(h => h.people.forEach(p => {
    rows.push(`<tr>
      <td style="color:#a2a6b0">${rows.length + 1}</td>
      <td><span class="badge ${h.eliminate ? 'out' : 'kept'}">${esc(h.prizeName)}</span></td>
      <td><b>${esc(p.name)}</b></td>
      <td>${esc(p.dept || '—')}</td>
      <td style="color:#a2a6b0;font-size:12px">${esc(h.time)}</td>
      <td><button class="row-del" data-delhist="${h.id}">撤销</button></td>
    </tr>`);
  }));
  $('#history-tbody').innerHTML = rows.join('') || '<tr><td colspan="6" style="text-align:center;color:#a2a6b0;padding:30px">暂无中奖记录</td></tr>';
}

function exportCSV() {
  if (!state.history.length) { toast('没有可导出的记录'); return; }
  const rows = [['奖项', '姓名', '部门', '中奖时间', '出局规则']];
  state.history.forEach(h => h.people.forEach(p => rows.push([h.prizeName, p.name, p.dept || '', h.time, h.eliminate ? '出局' : '保留'])));
  downloadCSV(rows, `中奖名单_${new Date().toISOString().slice(0, 10)}.csv`);
}
function exportEligible() {
  const pool = eligiblePool();
  if (!pool.length) { toast('没有剩余可抽的人'); return; }
  downloadCSV([['姓名', '部门']].concat(pool.map(p => [p.name, p.dept || ''])), `剩余名单_${new Date().toISOString().slice(0, 10)}.csv`);
  toast(`已导出 ${pool.length} 人`);
}
function downloadCSV(rows, filename) {
  const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ================= 全屏 / 快捷键 ================= */
function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.body.classList.toggle('fullscreen');
  }
}
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('fullscreen', !!document.fullscreenElement);
});

/* ================= 渲染全部 ================= */
function renderAll() {
  currentPrize();
  renderStage();
  renderPrizes();
  renderPeople();
  renderHistory();
}

/* ================= 事件绑定 ================= */
function bind() {
  $('#tabs').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (t) switchTab(t.dataset.tab);
  });
  $$('[data-goto]').forEach(el => el.addEventListener('click', () => switchTab(el.dataset.goto)));
  function switchTab(name) {
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
  }

  $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
  $('#btn-reset').addEventListener('click', () => confirmBox('重置数据', '将清空所有名单、奖项和中奖记录，恢复默认设置。此操作不可撤销。', () => {
    state = clone(DEFAULT_STATE);
    lastRecordId = null;
    resetStageIdle();
    save(); renderAll();
  }));

  $('#btn-start').addEventListener('click', startRoll);
  $('#btn-stop').addEventListener('click', stopRoll);
  $('#btn-redraw').addEventListener('click', redraw);
  $('#control-globe').addEventListener('change', e => {
    useGlobe = e.target.checked;
    localStorage.setItem('annual_lucky_draw_globe', useGlobe ? '1' : '0');
    if (!useGlobe && globeReady) LuckyGlobe.hide();
    updateGlobeBadge();
  });
  $('#control-prize').addEventListener('change', e => {
    state.currentPrizeId = e.target.value;
    resetStageIdle();
    save(); renderStage();
  });
  $('#control-count').addEventListener('input', () => {
    const prize = currentPrize();
    if (!prize) return;
    const cap = Math.min(remaining(prize.id), eligiblePool().length);
    const n = parseInt($('#control-count').value, 10) || 1;
    if (cap > 0 && n > cap) $('#cap-hint').textContent = `⚠️ 超出上限，最多只能抽 ${cap} 人`;
    else $('#cap-hint').textContent = cap === 0 ? '名额已满或奖池为空' : `本轮最多 ${cap} 人`;
  });

  // 奖项：文本 / 数量 / 规则
  $('#prize-list').addEventListener('change', e => {
    const el = e.target;
    const p = state.prizes.find(x => x.id === el.dataset.id);
    if (!p) return;
    if (el.classList.contains('prize-name')) {
      p.name = el.value.trim() || '未命名奖项';
    } else if (el.classList.contains('prize-count')) {
      const drawn = drawnCount(p.id);
      const val = parseInt(el.value, 10) || 1;
      if (val < drawn) toast(`名额不能小于已抽出的 ${drawn} 人，已自动校正`);
      p.count = Math.max(drawn, val);
      el.value = p.count;
    } else if (el.classList.contains('prize-eliminate')) {
      p.eliminate = el.checked;
      syncHistoryRule(p.id, p.eliminate); // 规则改动对历史生效 => 奖池立即重算
      toast(el.checked ? `「${p.name}」改为出局：中奖者不再参与后续抽奖` : `「${p.name}」改为保留：中奖者仍可参与后续抽奖`);
    } else if (el.classList.contains('prize-paused')) {
      p.paused = el.checked;
      toast(el.checked ? `「${p.name}」已暂停，抽奖时不可选` : `「${p.name}」已恢复`);
    }
    save(); renderAll();
  });
  $('#prize-list').addEventListener('click', e => {
    const btn = e.target.closest('.icon-btn');
    if (!btn) return;
    const { op, id } = btn.dataset;
    const i = state.prizes.findIndex(p => p.id === id);
    if (op === 'del') {
      if (state.history.some(h => h.prizeId === id)) {
        toast('该奖项已有中奖记录，不能删除（可先清空记录或暂停）');
        return;
      }
      state.prizes.splice(i, 1);
      if (state.currentPrizeId === id) state.currentPrizeId = state.prizes[0]?.id || '';
    } else if (op === 'up' && i > 0) {
      [state.prizes[i - 1], state.prizes[i]] = [state.prizes[i], state.prizes[i - 1]];
    } else if (op === 'down' && i < state.prizes.length - 1) {
      [state.prizes[i + 1], state.prizes[i]] = [state.prizes[i], state.prizes[i + 1]];
    }
    save(); renderAll();
  });
  $('#btn-add-prize').addEventListener('click', () => {
    state.prizes.push({ id: uid(), name: `奖项${state.prizes.length + 1}`, count: 1, eliminate: true, paused: false });
    save(); renderAll();
  });

  // 名单
  $('#btn-import').addEventListener('click', importPeople);
  $('#btn-demo').addEventListener('click', () => {
    $('#import-text').value = DEMO_PEOPLE.join('\n');
    $('#import-append').checked = false;
    toast('已填入示例名单，点击「导入名单」生效');
  });
  $('#btn-clear-people').addEventListener('click', () => confirmBox('清空名单', '将清空全部参与人员及中奖记录。确定吗？', () => {
    state.people = []; state.history = []; lastRecordId = null;
    resetStageIdle(); save(); renderAll();
  }));
  $('#people-search').addEventListener('input', renderPeople);
  $('#people-tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    state.people = state.people.filter(p => p.id !== btn.dataset.del);
    state.history.forEach(h => h.people = h.people.filter(p => p.id !== btn.dataset.del));
    save(); renderAll();
  });
  $('#btn-export-eligible').addEventListener('click', exportEligible);

  // 记录
  $('#btn-export').addEventListener('click', exportCSV);
  $('#btn-clear-history').addEventListener('click', () => confirmBox('清空记录', '将删除所有中奖记录，所有人恢复为可抽。确定吗？', () => {
    state.history = []; lastRecordId = null;
    resetStageIdle(); save(); renderAll();
  }));
  $('#history-filter').addEventListener('change', renderHistory);
  $('#history-tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-delhist]');
    if (!btn) return;
    confirmBox('撤销中奖', '撤销这条中奖记录，该人员将按当前规则回到奖池。确定吗？', () => {
      state.history = state.history.filter(h => h.id !== btn.dataset.delhist);
      if (lastRecordId && !state.history.some(h => h.id === lastRecordId)) lastRecordId = null;
      save(); renderAll();
    });
  });

  // 备份 / 恢复
  $('#btn-backup').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `抽奖系统备份_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出完整备份（名单 / 奖项 / 规则 / 记录）');
  });
  $('#btn-restore').addEventListener('click', () => $('#restore-file').click());
  $('#restore-file').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed.people) || !Array.isArray(parsed.prizes) || !Array.isArray(parsed.history)) {
          throw new Error('格式不符');
        }
        confirmBox('恢复数据', '当前所有数据将被备份文件覆盖，确定恢复吗？', () => {
          state = normalize(parsed);
          lastRecordId = state.history.length ? state.history[state.history.length - 1].id : null;
          resetStageIdle();
          save(); renderAll();
          toast('✅ 数据已恢复');
        });
      } catch (err) {
        toast('备份文件无法解析，请选择本系统导出的 JSON');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  // 弹窗
  $('#modal-cancel').addEventListener('click', () => { $('#modal-mask').classList.remove('show'); confirmCb = null; });
  $('#modal-ok').addEventListener('click', () => {
    $('#modal-mask').classList.remove('show');
    if (confirmCb) { const cb = confirmCb; confirmCb = null; cb(); }
  });

  // 快捷键
  document.addEventListener('keydown', e => {
    if ($('#modal-mask').classList.contains('show')) return;
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (e.code === 'Space') { e.preventDefault(); rolling ? stopRoll() : startRoll(); }
    else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  });
}

const DEMO_PEOPLE = [
  '张伟,技术部','王芳,市场部','李娜,财务部','刘强,技术部','陈静,人事部',
  '杨洋,销售部','赵敏,运营部','黄磊,技术部','周杰,设计部','吴婷,财务部',
  '徐明,销售部','孙丽,市场部','马超,技术部','朱琳,人事部','胡军,运营部',
  '郭靖,设计部','何欣,财务部','高翔,销售部','林峰,技术部','罗玉,市场部',
];

/* ---------- 3D 星球初始化 ---------- */
function updateGlobeBadge() {
  const badge = $('#globe-badge');
  const row = $('#globe-toggle-row');
  if (!globeReady) {
    badge.textContent = '不可用·2D';
    badge.className = 'globe-badge off';
    row.style.opacity = '.6';
  } else {
    badge.textContent = useGlobe ? '就绪' : '已关闭';
    badge.className = 'globe-badge ' + (useGlobe ? 'on' : 'off');
    row.style.opacity = '1';
  }
}
function initGlobe() {
  useGlobe = localStorage.getItem('annual_lucky_draw_globe') !== '0';
  $('#control-globe').checked = useGlobe;
  if (typeof window.LuckyGlobe === 'undefined') { updateGlobeBadge(); return; }
  globeReady = window.LuckyGlobe.init($('#globe-container'));
  window.LuckyGlobe.setEnabled(useGlobe);
  updateGlobeBadge();
}

/* ---------- 初始化 ---------- */
bind();
initGlobe();
renderAll();
