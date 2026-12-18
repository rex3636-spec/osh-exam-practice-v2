/* 職業安全衛生考題練習系統：前端主程式
 * 依賴：vendor/lucide.min.js、js/osh-core.js、js/questions-data.js、js/laws-data.js
 * 原則：所有插入 innerHTML 的動態內容一律經 h()（HTML 轉義）處理。
 */
(function () {
  'use strict';

  const core = window.OSHCore;
  const editor = window.OSHEditor;
  const h = core.escapeHtml;

  // =========================================================================
  // 1. 常數與資料
  // =========================================================================
  const QUESTION_TYPES = [
    { id: 'all', label: '全部題型', color: 'bg-slate-800 text-white' },
    { id: 'single', label: '單選題', color: 'bg-sky-100 text-sky-800' },
    { id: 'multi', label: '複選題', color: 'bg-indigo-100 text-indigo-800' },
    { id: 'tf', label: '是非題', color: 'bg-emerald-100 text-emerald-800' },
    { id: 'blank', label: '填空題', color: 'bg-amber-100 text-amber-800' },
    { id: 'match', label: '配對題', color: 'bg-purple-100 text-purple-800' },
    { id: 'connect', label: '連連看題', color: 'bg-pink-100 text-pink-800' },
    { id: 'calc', label: '計算題', color: 'bg-orange-100 text-orange-800' },
    { id: 'order', label: '排序題', color: 'bg-cyan-100 text-cyan-800' },
    { id: 'image', label: '看圖回答題', color: 'bg-teal-100 text-teal-800' },
    { id: 'cloze', label: '配合題', color: 'bg-rose-100 text-rose-800' },
  ];

  const DEFAULT_QUESTIONS = Array.isArray(window.OSH_DEFAULT_QUESTIONS) ? window.OSH_DEFAULT_QUESTIONS : [];
  const DEFAULT_LAWS = Array.isArray(window.OSH_LAWS_DATA) ? window.OSH_LAWS_DATA : [];

  const API_URL = 'api/questions';
  const API_REGULATIONS_URL = 'api/regulations';
  const API_ADMIN_URL = 'api/admin';
  const LOCAL_BANK_KEY = 'osh_local_bank_v1';
  const ADMIN_TOKEN_KEY = 'osh_admin_token';
  const CLOUD_BATCH = 200;
  const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
  // 含「以上皆是／皆非」等選項的題目不打亂選項順序，避免語意錯亂
  const NO_SHUFFLE_RE = /以上皆|以上均|以上都|皆是|皆非|均是|均非|全部皆/;

  // =========================================================================
  // 2. 狀態
  // =========================================================================
  // 題庫 = 基礎題庫（雲端資料庫或內建）＋ 本機變更（自訂／修改的題目、隱藏的題目、修改過的法規）
  let baseQuestions = DEFAULT_QUESTIONS.slice();
  let baseLaws = DEFAULT_LAWS.slice();
  let localBank = { questions: {}, deleted: [], regulations: null };
  let allQuestions = DEFAULT_QUESTIONS.slice();
  let lawsData = DEFAULT_LAWS.slice();
  let activeFilter = 'all';
  let reviewWrongMode = false;
  let shuffleMode = false;
  let filteredQuestions = allQuestions.slice();
  let currentIndex = 0;

  let apiOnline = false;
  const serverBaseIds = new Set();      // 雲端資料庫中的題號
  const serverIds = new Set();          // 可由伺服器批改的題號（雲端題目且本機未修改）

  let adminToken = '';
  let adminVerified = false;

  const userState = {
    results: {}, // { [qId]: { isCorrect: boolean, answered: true } }
    drafts: {},  // 送出前的暫存作答
  };

  let connectSelectedLeft = null;
  const displayOrders = new Map();      // 每題選項的顯示順序（本次瀏覽固定，避免重繪時跳動）

  function lucideRefresh() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
  }

  function loadSavedState() {
    try {
      const raw = localStorage.getItem('osh_quiz_state_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.results && typeof parsed.results === 'object') userState.results = parsed.results;
      }
    } catch (e) { /* localStorage 不可用時忽略 */ }
  }

  function saveState() {
    try {
      localStorage.setItem('osh_quiz_state_v1', JSON.stringify({ results: userState.results }));
    } catch (e) { /* 忽略 */ }
  }

  function loadLocalBank() {
    try {
      const raw = localStorage.getItem(LOCAL_BANK_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const questions = {};
      if (parsed && parsed.questions && typeof parsed.questions === 'object') {
        Object.values(parsed.questions).forEach(q => { if (!core.validateQuestion(q)) questions[q.id] = q; });
      }
      const deleted = Array.isArray(parsed && parsed.deleted) ? parsed.deleted.filter(id => typeof id === 'string') : [];
      const regs = Array.isArray(parsed && parsed.regulations) && parsed.regulations.every(r => !core.validateRegulation(r)) ? parsed.regulations : null;
      localBank = { questions, deleted, regulations: regs };
    } catch (e) { /* 資料損毀時忽略 */ }
  }

  // 回傳是否成功（瀏覽器儲存空間不足時回傳 false）
  function persistLocalBank() {
    try {
      const empty = !Object.keys(localBank.questions).length && !localBank.deleted.length && !localBank.regulations;
      if (empty) localStorage.removeItem(LOCAL_BANK_KEY);
      else localStorage.setItem(LOCAL_BANK_KEY, JSON.stringify(localBank));
      return true;
    } catch (e) {
      return false;
    }
  }

  function rebuildBank() {
    const deleted = new Set(localBank.deleted);
    const merged = new Map();
    baseQuestions.forEach(q => { if (!deleted.has(q.id)) merged.set(q.id, q); });
    Object.values(localBank.questions).forEach(q => merged.set(q.id, q));
    allQuestions = Array.from(merged.values());
    lawsData = localBank.regulations || baseLaws;

    serverIds.clear();
    if (apiOnline) serverBaseIds.forEach(id => { if (!localBank.questions[id] && !deleted.has(id)) serverIds.add(id); });
  }

  // 題目內容變更後，清除該題的暫存作答、作答結果與選項順序
  function invalidateQuestion(id) {
    delete userState.drafts[id];
    delete userState.results[id];
    clearDisplayOrders(id);
  }

  function getSessionId() {
    try {
      let id = localStorage.getItem('osh_session_id');
      if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
        id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
          : Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('-');
        localStorage.setItem('osh_session_id', id);
      }
      return id;
    } catch (e) {
      return 'anon-' + Math.random().toString(36).slice(2, 12);
    }
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  // 本地日期（避免 toISOString() 以 UTC 計算造成台灣早上 8 點前差一天）
  function localDateStr(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function parseLocalDate(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || '');
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }

  function bankIds() {
    return new Set(allQuestions.map(q => q.id));
  }

  // 只統計目前題庫中存在的題目（避免已移除題目的舊紀錄造成數字錯誤）
  function resultsInBank() {
    const ids = bankIds();
    return Object.entries(userState.results).filter(([id]) => ids.has(id));
  }

  // =========================================================================
  // 3. 隨機排序工具
  // =========================================================================
  function shuffled(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function displayOrder(q, kind, n) {
    const key = q.id + '|' + kind;
    let order = displayOrders.get(key);
    if (!order || order.length !== n) {
      order = shuffled(Array.from({ length: n }, (_, i) => i));
      displayOrders.set(key, order);
    }
    return order;
  }

  function optionOrder(q) {
    if (q.options.some(o => NO_SHUFFLE_RE.test(o))) return q.options.map((_, i) => i);
    return displayOrder(q, 'opt', q.options.length);
  }

  function clearDisplayOrders(qId) {
    for (const key of Array.from(displayOrders.keys())) {
      if (key.startsWith(qId + '|')) displayOrders.delete(key);
    }
  }

  // =========================================================================
  // 4. 篩選與導覽
  // =========================================================================
  function applyFilter(keepCurrent) {
    const keepId = keepCurrent && filteredQuestions[currentIndex] ? filteredQuestions[currentIndex].id : null;
    let list;
    if (reviewWrongMode) {
      list = allQuestions.filter(q => userState.results[q.id] && !userState.results[q.id].isCorrect);
    } else if (activeFilter === 'all') {
      list = allQuestions.slice();
    } else {
      list = allQuestions.filter(q => q.type === activeFilter);
    }
    filteredQuestions = shuffleMode ? shuffled(list) : list;

    if (keepId) {
      const idx = filteredQuestions.findIndex(q => q.id === keepId);
      currentIndex = idx >= 0 ? idx : 0;
    }
    if (currentIndex >= filteredQuestions.length) currentIndex = 0;
    renderFilters();
    renderProgress();
    renderQuestion();
  }

  function renderFilters() {
    const container = document.getElementById('type-filters');
    container.innerHTML = '';
    QUESTION_TYPES.forEach(t => {
      const count = t.id === 'all' ? allQuestions.length : allQuestions.filter(q => q.type === t.id).length;
      const active = !reviewWrongMode && activeFilter === t.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.type = t.id;
      btn.className = `type-chip px-2.5 py-1 rounded-full text-xs font-medium transition border ${
        active
          ? 'bg-[#0f2942] text-white border-[#0f2942] shadow-sm'
          : 'bg-white text-slate-600 border-slate-200 hover:border-amber-400 hover:text-slate-900'
      }`;
      btn.textContent = `${t.label} (${count})`;
      btn.addEventListener('click', () => {
        reviewWrongMode = false;
        activeFilter = t.id;
        currentIndex = 0;
        applyFilter();
      });
      container.appendChild(btn);
    });
  }

  function renderProgress() {
    const total = filteredQuestions.length;
    const answeredInSet = filteredQuestions.filter(q => userState.results[q.id]).length;
    const correctInSet = filteredQuestions.filter(q => userState.results[q.id] && userState.results[q.id].isCorrect).length;
    const wrongTotal = resultsInBank().filter(([, r]) => !r.isCorrect).length;

    document.getElementById('wrong-count-badge').textContent = wrongTotal;
    document.getElementById('progress-label').textContent = `${answeredInSet} / ${total}`;
    document.getElementById('score-label').textContent = correctInSet;
    document.getElementById('progress-bar').style.width = total > 0 ? `${Math.round((answeredInSet / total) * 100)}%` : '0%';
    document.getElementById('q-index-indicator').textContent = total > 0 ? `第 ${currentIndex + 1} / ${total} 題` : '無符合題目';

    document.getElementById('btn-prev').disabled = currentIndex <= 0 || total === 0;
    document.getElementById('btn-next').disabled = currentIndex >= total - 1 || total === 0;
  }

  function getTypeMeta(typeId) {
    return QUESTION_TYPES.find(t => t.id === typeId) || QUESTION_TYPES[0];
  }

  function statusPill(isCorrect) {
    return `<span class="status-pill text-xs font-bold px-2.5 py-1 rounded-full ${isCorrect ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}">${isCorrect ? '✓ 答對' : '✕ 答錯'}</span>`;
  }

  // =========================================================================
  // 5. 題目渲染（10 種題型）
  // =========================================================================
  function renderQuestion() {
    const stage = document.getElementById('question-stage');
    connectSelectedLeft = null;

    if (filteredQuestions.length === 0) {
      stage.innerHTML = `
        <div class="text-center py-12 space-y-3">
          <i data-lucide="check-circle-2" class="w-12 h-12 text-emerald-500 mx-auto"></i>
          <h3 class="text-base font-bold text-slate-800">${reviewWrongMode ? '太棒了！目前沒有錯題需要複習' : '此分類尚無題目'}</h3>
          <p class="text-sm text-slate-500">切換至「全部題型」繼續練習。</p>
          <button type="button" id="btn-back-all" class="px-4 py-2 rounded-xl bg-[#0f2942] text-white text-sm font-medium">顯示全部題型</button>
        </div>`;
      stage.querySelector('#btn-back-all').addEventListener('click', () => {
        reviewWrongMode = false; activeFilter = 'all'; currentIndex = 0; applyFilter();
      });
      lucideRefresh();
      return;
    }

    const q = filteredQuestions[currentIndex];
    const meta = getTypeMeta(q.type);
    const res = userState.results[q.id];

    stage.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="px-2.5 py-0.5 rounded-md text-xs font-bold ${meta.color}">${h(meta.label)}</span>
          <span class="px-2 py-0.5 rounded-md text-xs font-medium bg-slate-100 text-slate-600">${h(q.category)}</span>
          ${q.source ? `<span class="px-2 py-0.5 rounded-md text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200">${h(q.source)}</span>` : ''}
          <span class="text-xs font-mono text-slate-400">${h(q.id)}</span>
        </div>
        ${res ? statusPill(res.isCorrect) : ''}
      </div>
      <h3 class="text-base sm:text-lg font-semibold text-slate-900 leading-relaxed">${h(q.prompt)}</h3>
      <div id="q-body" class="space-y-3"></div>
      <div class="flex flex-wrap items-center gap-2 pt-2">
        <button type="button" id="btn-submit" class="px-5 py-2.5 rounded-xl bg-amber-500 text-[#0f2942] text-sm font-bold hover:bg-amber-400 transition shadow-sm flex items-center gap-1.5">
          <i data-lucide="check" class="w-4 h-4"></i> 送出批改
        </button>
        <button type="button" id="btn-clear-q" class="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-600 text-sm font-medium hover:bg-slate-50 transition">
          重作本題
        </button>
      </div>
      <div id="q-feedback" class="hidden"></div>
    `;

    const body = document.getElementById('q-body');
    if (q.type === 'single' || q.type === 'image') renderSingleOrImage(q, body);
    else if (q.type === 'multi') renderMulti(q, body);
    else if (q.type === 'tf') renderTF(q, body);
    else if (q.type === 'blank') renderBlank(q, body);
    else if (q.type === 'match') renderMatch(q, body);
    else if (q.type === 'connect') renderConnect(q, body);
    else if (q.type === 'calc') renderCalc(q, body);
    else if (q.type === 'order') renderOrder(q, body);
    else if (q.type === 'cloze') renderCloze(q, body);

    document.getElementById('btn-submit').addEventListener('click', () => gradeQuestion(q));
    document.getElementById('btn-clear-q').addEventListener('click', () => {
      delete userState.results[q.id];
      delete userState.drafts[q.id];
      clearDisplayOrders(q.id);
      saveState();
      renderProgress();
      renderQuestion();
    });

    if (res) showFeedback(q, res.isCorrect);
    lucideRefresh();
  }

  // --- 單選與看圖 ---
  function renderSingleOrImage(q, body) {
    if (q.type === 'image' && core.isSafeImageSrc(q.imageSrc)) {
      const imgWrap = document.createElement('div');
      imgWrap.className = 'rounded-xl overflow-hidden border border-slate-200 bg-slate-50 max-w-lg mx-auto mb-4';
      const img = document.createElement('img');
      img.src = q.imageSrc;
      img.alt = q.imageAlt || '題目示意圖';
      img.loading = 'lazy';
      img.className = 'w-full h-auto max-h-80 object-contain mx-auto';
      imgWrap.appendChild(img);
      body.appendChild(imgWrap);
    }
    const chosen = userState.drafts[q.id];
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
    optionOrder(q).forEach((idx, pos) => {
      const opt = q.options[idx];
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSel = chosen === idx;
      btn.className = `w-full text-left px-4 py-3 rounded-xl border text-sm transition flex items-start gap-3 ${
        isSel ? 'border-amber-500 bg-amber-50 text-slate-900 font-semibold ring-2 ring-amber-200'
              : 'border-slate-200 bg-white hover:border-slate-400 text-slate-700'
      }`;
      btn.innerHTML = `<span class="w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-xs font-bold ${isSel ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'}">${labels[pos]}</span><span>${h(opt)}</span>`;
      btn.addEventListener('click', () => {
        userState.drafts[q.id] = idx;
        renderQuestion();
      });
      body.appendChild(btn);
    });
  }

  // --- 複選 ---
  function renderMulti(q, body) {
    if (!Array.isArray(userState.drafts[q.id])) userState.drafts[q.id] = [];
    const selected = userState.drafts[q.id];
    const hint = document.createElement('p');
    hint.className = 'text-xs text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-lg inline-block font-medium';
    hint.textContent = '可勾選多個答案，全部選對才給分';
    body.appendChild(hint);

    optionOrder(q).forEach(idx => {
      const opt = q.options[idx];
      const active = selected.includes(idx);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `w-full text-left px-4 py-3 rounded-xl border text-sm transition flex items-center gap-3 ${
        active ? 'border-indigo-500 bg-indigo-50 text-indigo-950 font-semibold ring-2 ring-indigo-200'
               : 'border-slate-200 bg-white hover:border-slate-400 text-slate-700'
      }`;
      btn.innerHTML = `<span class="w-5 h-5 rounded shrink-0 flex items-center justify-center text-xs font-bold border ${active ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 bg-white'}">${active ? '✓' : ''}</span><span>${h(opt)}</span>`;
      btn.addEventListener('click', () => {
        const cur = userState.drafts[q.id];
        userState.drafts[q.id] = cur.includes(idx) ? cur.filter(i => i !== idx) : [...cur, idx];
        renderQuestion();
      });
      body.appendChild(btn);
    });
  }

  // --- 是非 ---
  function renderTF(q, body) {
    const chosen = userState.drafts[q.id];
    const wrap = document.createElement('div');
    wrap.className = 'grid grid-cols-2 gap-3 max-w-md';
    [
      { val: true, label: '○ 正確（是）' },
      { val: false, label: '✕ 錯誤（非）' },
    ].forEach(item => {
      const active = chosen === item.val;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `py-5 px-4 rounded-2xl border-2 text-base font-bold transition ${
        active
          ? (item.val ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-rose-600 bg-rose-50 text-rose-800')
          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'
      }`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        userState.drafts[q.id] = item.val;
        renderQuestion();
      });
      wrap.appendChild(btn);
    });
    body.appendChild(wrap);
  }

  // --- 填空 ---
  function renderBlank(q, body) {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 500;
    input.value = userState.drafts[q.id] || '';
    input.placeholder = q.placeholder || '請輸入答案';
    input.className = 'w-full max-w-sm px-4 py-3 rounded-xl border border-slate-300 text-base focus:outline-none focus:ring-2 focus:ring-amber-400';
    input.addEventListener('input', e => {
      userState.drafts[q.id] = e.target.value;
    });
    body.appendChild(input);
  }

  // --- 配對（下拉選單）---
  function renderMatch(q, body) {
    if (!userState.drafts[q.id]) userState.drafts[q.id] = {};
    const draft = userState.drafts[q.id];
    const leftOrder = displayOrder(q, 'left', q.leftItems.length);
    const rightOrder = displayOrder(q, 'right', q.rightOptions.length);
    leftOrder.forEach(li => {
      const item = q.leftItems[li];
      const key = String(item.id);
      const row = document.createElement('div');
      row.className = 'flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50';
      const sel = document.createElement('select');
      sel.className = 'px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm sm:w-60 focus:outline-none focus:ring-2 focus:ring-purple-400';
      sel.innerHTML = `<option value="">-- 請選擇配對 --</option>` +
        rightOrder.map(i => `<option value="${i}" ${draft[key] === i ? 'selected' : ''}>${h(q.rightOptions[i])}</option>`).join('');
      sel.addEventListener('change', e => {
        if (e.target.value === '') delete userState.drafts[q.id][key];
        else userState.drafts[q.id][key] = Number(e.target.value);
      });
      row.innerHTML = `<span class="text-sm font-medium text-slate-800">${h(item.text)}</span>`;
      row.appendChild(sel);
      body.appendChild(row);
    });
  }

  // --- 連連看（SVG）---
  function renderConnect(q, body) {
    if (!userState.drafts[q.id]) userState.drafts[q.id] = {};
    const pairs = userState.drafts[q.id];

    const toolbar = document.createElement('div');
    toolbar.className = 'flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 mb-2';
    toolbar.innerHTML = `<span>點擊左側「圓點項目」→ 再點擊右側「對應項目」即可自動連線。</span>
      <button type="button" id="btn-clear-lines" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium">清除所有連線</button>`;
    body.appendChild(toolbar);

    const board = document.createElement('div');
    board.id = 'connect-board';
    board.className = 'relative grid grid-cols-2 gap-10 sm:gap-20 py-2 select-none';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('match-svg');
    svg.id = 'connect-svg';

    const leftCol = document.createElement('div');
    leftCol.className = 'space-y-3 z-10';
    displayOrder(q, 'left', q.leftItems.length).forEach(li => {
      const item = q.leftItems[li];
      const btn = document.createElement('button');
      btn.type = 'button';
      const isPicked = connectSelectedLeft === item.id;
      const isLinked = Boolean(pairs[item.id]);
      btn.dataset.leftId = item.id;
      btn.className = `connect-left w-full text-left px-3 py-3 rounded-xl border text-xs sm:text-sm font-medium transition flex items-center justify-between gap-2 ${
        isPicked ? 'border-pink-600 bg-pink-50 text-pink-900 ring-2 ring-pink-200'
                 : isLinked ? 'border-sky-400 bg-sky-50 text-slate-900'
                            : 'border-slate-200 bg-white hover:border-pink-300 text-slate-800'
      }`;
      btn.innerHTML = `<span>${h(item.text)}</span><span class="w-3 h-3 rounded-full shrink-0 ${isPicked ? 'bg-pink-600' : isLinked ? 'bg-sky-500' : 'bg-slate-300'}"></span>`;
      btn.addEventListener('click', () => {
        connectSelectedLeft = item.id;
        renderConnectRedraw(q);
      });
      leftCol.appendChild(btn);
    });

    const rightCol = document.createElement('div');
    rightCol.className = 'space-y-3 z-10';
    displayOrder(q, 'right', q.rightItems.length).forEach(ri => {
      const item = q.rightItems[ri];
      const isLinked = Object.values(pairs).includes(item.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.rightId = item.id;
      btn.className = `connect-right w-full text-left px-3 py-3 rounded-xl border text-xs sm:text-sm font-medium transition flex items-center gap-2 ${
        isLinked ? 'border-sky-400 bg-sky-50 text-slate-900'
                 : 'border-slate-200 bg-white hover:border-pink-300 text-slate-800'
      }`;
      btn.innerHTML = `<span class="w-3 h-3 rounded-full shrink-0 ${isLinked ? 'bg-sky-500' : 'bg-slate-300'}"></span><span>${h(item.text)}</span>`;
      btn.addEventListener('click', () => {
        if (!connectSelectedLeft) {
          showToast('請先點擊左側項目');
          return;
        }
        // 允許多個左側項目連到同一個右側項目（例如 CN12：5 項對應 3 類控制措施）
        pairs[connectSelectedLeft] = item.id;
        connectSelectedLeft = null;
        renderConnectRedraw(q);
      });
      rightCol.appendChild(btn);
    });

    board.appendChild(svg);
    board.appendChild(leftCol);
    board.appendChild(rightCol);
    body.appendChild(board);

    toolbar.querySelector('#btn-clear-lines').addEventListener('click', () => {
      userState.drafts[q.id] = {};
      connectSelectedLeft = null;
      renderConnectRedraw(q);
    });

    requestAnimationFrame(() => drawConnectLines(q));
  }

  function renderConnectRedraw(q) {
    const body = document.getElementById('q-body');
    body.innerHTML = '';
    renderConnect(q, body);
  }

  function cssEscape(v) {
    return (window.CSS && CSS.escape) ? CSS.escape(String(v)) : String(v).replace(/["\\]/g, '\\$&');
  }

  function drawConnectLines(q) {
    const board = document.getElementById('connect-board');
    const svg = document.getElementById('connect-svg');
    if (!board || !svg) return;
    const rect = board.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const pairs = userState.drafts[q.id] || {};
    const res = userState.results[q.id];

    Object.entries(pairs).forEach(([lId, rId]) => {
      const lBtn = board.querySelector(`[data-left-id="${cssEscape(lId)}"]`);
      const rBtn = board.querySelector(`[data-right-id="${cssEscape(rId)}"]`);
      if (!lBtn || !rBtn) return;
      const lRect = lBtn.getBoundingClientRect();
      const rRect = rBtn.getBoundingClientRect();
      const x1 = lRect.right - rect.left;
      const y1 = lRect.top + lRect.height / 2 - rect.top;
      const x2 = rRect.left - rect.left;
      const y2 = rRect.top + rRect.height / 2 - rect.top;
      const cx = (x1 + x2) / 2;

      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-width', '3');
      path.setAttribute('stroke-linecap', 'round');
      let stroke = '#0284c7';
      if (res) stroke = q.answerMap[lId] === rId ? '#059669' : '#dc2626';
      path.setAttribute('stroke', stroke);
      svg.appendChild(path);
    });
  }

  // --- 計算 ---
  function renderCalc(q, body) {
    if (!userState.drafts[q.id]) userState.drafts[q.id] = {};
    const draft = userState.drafts[q.id];
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 sm:grid-cols-2 gap-4';
    q.fields.forEach(f => {
      const box = document.createElement('div');
      box.className = 'p-3.5 rounded-xl border border-slate-200 bg-orange-50/40 space-y-1.5';
      box.innerHTML = `<label class="text-xs font-bold text-slate-700 block">${h(f.label)} ${f.unit ? `<span class="font-normal text-slate-500">(${h(f.unit)})</span>` : ''}</label>`;
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.value = draft[f.key] !== undefined ? draft[f.key] : '';
      input.placeholder = '輸入計算數值';
      input.className = 'w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-400';
      input.addEventListener('input', e => {
        userState.drafts[q.id][f.key] = e.target.value;
      });
      box.appendChild(input);
      grid.appendChild(box);
    });
    body.appendChild(grid);
  }

  // --- 排序 ---
  function renderOrder(q, body) {
    if (!Array.isArray(userState.drafts[q.id])) userState.drafts[q.id] = q.initialOrder.slice();
    const arr = userState.drafts[q.id];
    arr.forEach((text, idx) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 bg-white';
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-7 h-7 rounded-full bg-cyan-100 text-cyan-800 text-xs font-bold flex items-center justify-center shrink-0">${idx + 1}</span>
          <span class="text-sm font-medium text-slate-800">${h(text)}</span>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" data-dir="-1" class="move-btn p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 disabled:opacity-30" ${idx === 0 ? 'disabled' : ''} title="上移">▲</button>
          <button type="button" data-dir="1" class="move-btn p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 disabled:opacity-30" ${idx === arr.length - 1 ? 'disabled' : ''} title="下移">▼</button>
        </div>
      `;
      row.querySelectorAll('.move-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const target = idx + Number(btn.dataset.dir);
          if (target < 0 || target >= arr.length) return;
          [arr[idx], arr[target]] = [arr[target], arr[idx]];
          renderQuestion();
        });
      });
      body.appendChild(row);
    });
  }

  // --- 配合題（代碼選擇）---
  function renderCloze(q, body) {
    if (!userState.drafts[q.id]) userState.drafts[q.id] = {};
    const draft = userState.drafts[q.id];

    const bankDiv = document.createElement('div');
    bankDiv.className = 'p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap gap-2 mb-3';
    q.bank.forEach(b => {
      const chip = document.createElement('span');
      chip.className = 'px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-xs font-semibold text-rose-900 shadow-sm';
      chip.textContent = `${b.code}. ${b.label}`;
      bankDiv.appendChild(chip);
    });
    body.appendChild(bankDiv);

    displayOrder(q, 'sub', q.subItems.length).forEach(si => {
      const sub = q.subItems[si];
      const row = document.createElement('div');
      row.className = 'flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-white';
      row.innerHTML = `<span class="text-sm text-slate-800">${h(sub.text)}</span>`;
      const sel = document.createElement('select');
      sel.className = 'px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-sm font-semibold sm:w-44 focus:outline-none focus:ring-2 focus:ring-rose-400';
      sel.innerHTML = `<option value="">-- 選擇代碼 --</option>` +
        q.bank.map(b => `<option value="${h(b.code)}" ${draft[sub.id] === b.code ? 'selected' : ''}>${h(b.code)}. ${h(b.label.slice(0, 10))}${b.label.length > 10 ? '…' : ''}</option>`).join('');
      sel.addEventListener('change', e => {
        if (e.target.value === '') delete userState.drafts[q.id][sub.id];
        else userState.drafts[q.id][sub.id] = e.target.value;
      });
      row.appendChild(sel);
      body.appendChild(row);
    });
  }

  // =========================================================================
  // 6. 批改與回饋
  // =========================================================================
  const INCOMPLETE_MSG = {
    single: '請先選擇一個選項', image: '請先選擇一個選項', multi: '請至少勾選一個選項',
    tf: '請選擇「是」或「非」', blank: '請輸入答案', match: '請完成所有配對下拉選單',
    connect: '請完成全部連連看連線', calc: '請填寫所有計算欄位（需為數字）', order: '請完成排序',
    cloze: '請完成所有配合題選項',
  };

  function gradeQuestion(q) {
    let answer = userState.drafts[q.id];
    if (q.type === 'order' && !Array.isArray(answer)) answer = q.initialOrder.slice();

    const isCorrect = core.grade(q, answer);
    if (isCorrect === null) {
      showToast(INCOMPLETE_MSG[q.type] || '請完成作答');
      return;
    }

    userState.results[q.id] = { isCorrect, answered: true };
    saveState();
    recordAttempt(q, answer);
    renderProgress();
    renderStats();
    showFeedback(q, isCorrect);
    if (q.type === 'connect') drawConnectLines(q);
    const header = document.querySelector('#question-stage .border-b');
    if (header) {
      const old = header.querySelector('.status-pill');
      if (old) old.remove();
      header.insertAdjacentHTML('beforeend', statusPill(isCorrect));
    }
  }

  function showFeedback(q, isCorrect) {
    const box = document.getElementById('q-feedback');
    if (!box) return;
    box.className = `p-4 rounded-xl border text-sm space-y-1.5 fade-in ${
      isCorrect ? 'bg-emerald-50 border-emerald-200 text-emerald-950' : 'bg-rose-50 border-rose-200 text-rose-950'
    }`;
    box.innerHTML = `
      <div class="font-bold flex items-center gap-1.5">
        <span>${isCorrect ? '✓ 回答正確！' : '✕ 回答有誤，請檢視解析：'}</span>
      </div>
      <p class="leading-relaxed whitespace-pre-line">${h(q.explanation || '')}</p>
      <div class="text-xs opacity-80 pt-1 font-medium">法規依據：${h(q.lawRef || '臺灣現行職業安全衛生相關法規')}</div>
    `;
  }

  // =========================================================================
  // 7. 後端 API（Turso）
  // =========================================================================
  const sessionId = getSessionId();

  function setApiStatus(kind, detail) {
    const el = document.getElementById('api-status');
    if (!el) return;
    const map = {
      online: ['bg-emerald-50 text-emerald-800', `題庫來源：Turso 資料庫（/api/questions，共 ${detail} 題）；作答紀錄會由伺服器批改並保存。`],
      offline: ['bg-amber-50 text-amber-800', `題庫來源：內建題庫（API 無法使用：${detail}）。作答紀錄僅保存在本機瀏覽器。`],
      file: ['bg-slate-100 text-slate-600', '題庫來源：內建題庫（以檔案方式開啟，不連線 API）。作答紀錄僅保存在本機瀏覽器。'],
    };
    const [cls, text] = map[kind];
    el.className = `text-xs font-medium px-3 py-2 rounded-lg ${cls}`;
    el.textContent = text;
  }

  async function fetchJson(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!(r.headers.get('content-type') || '').includes('application/json')) throw new Error('回應不是 JSON');
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadFromApi(fresh) {
    if (!/^https?:$/.test(location.protocol)) { setApiStatus('file'); updateAdminMode(); return; }
    const bust = fresh ? `&_=${Date.now()}` : '';
    try {
      const regsPromise = fetchJson(`${API_REGULATIONS_URL}?v=1${bust}`, 10000).catch(() => null);
      const fetched = [];
      let offset = 0;
      let total = Infinity;
      while (offset < total) {
        const data = await fetchJson(`${API_URL}?limit=500&offset=${offset}${bust}`, 15000);
        if (!data || !Array.isArray(data.questions)) throw new Error('回應格式錯誤');
        fetched.push(...data.questions);
        total = Number(data.total) || 0;
        if (data.questions.length === 0) break;
        offset += data.questions.length;
      }
      const valid = fetched.filter(q => !core.validateQuestion(q));
      if (valid.length === 0) throw new Error('資料庫中沒有可用題目');

      const regs = await regsPromise;
      if (regs && Array.isArray(regs.regulations)) baseLaws = regs.regulations.filter(r => !core.validateRegulation(r));

      baseQuestions = valid;
      serverBaseIds.clear();
      valid.forEach(q => serverBaseIds.add(q.id));
      apiOnline = true;
      rebuildBank();
      setApiStatus('online', valid.length);
      refreshAllViews();
    } catch (err) {
      apiOnline = false;
      setApiStatus('offline', err && err.name === 'AbortError' ? '連線逾時' : (err && err.message) || '未知錯誤');
    }
    updateAdminMode();
  }

  // 題庫或法規變動後，更新所有畫面
  function refreshAllViews() {
    applyFilter(true);
    renderLaws(document.getElementById('law-search').value);
    if (!document.getElementById('tab-stats').classList.contains('hidden')) renderStats();
    if (!document.getElementById('tab-plan').classList.contains('hidden')) renderPlan();
    if (!document.getElementById('tab-sprint').classList.contains('hidden')) renderSprint();
    if (!document.getElementById('tab-admin').classList.contains('hidden')) renderAdmin();
  }

  function recordAttempt(q, answer) {
    if (!apiOnline || !serverIds.has(q.id)) return;
    fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, questionId: q.id, userAnswer: answer }),
      keepalive: true,
    }).catch(() => { /* 離線或失敗時不影響本機練習 */ });
  }

  // =========================================================================
  // 8. 法規速查、統計、匯出／匯入
  // =========================================================================
  function renderLaws(keyword = '') {
    const kw = keyword.trim().toLowerCase();
    const list = document.getElementById('law-list');
    list.innerHTML = '';
    const matched = lawsData.filter(l =>
      !kw || l.title.toLowerCase().includes(kw) || l.tag.toLowerCase().includes(kw) || l.points.some(p => p.toLowerCase().includes(kw))
    );
    if (matched.length === 0) {
      list.innerHTML = `<div class="col-span-full text-center py-8 text-sm text-slate-500">找不到符合「${h(keyword)}」的法規重點</div>`;
      return;
    }
    matched.forEach(l => {
      const card = document.createElement('div');
      card.className = 'p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2';
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <h4 class="text-sm font-bold text-[#0f2942]">${h(l.title)}</h4>
          <span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 text-amber-800 shrink-0">${h(l.tag)}</span>
        </div>
        <ul class="list-disc pl-4 space-y-1 text-xs sm:text-sm text-slate-700 leading-relaxed">
          ${l.points.map(p => `<li>${h(p)}</li>`).join('')}
        </ul>
      `;
      list.appendChild(card);
    });
  }

  function renderStats() {
    const results = resultsInBank();
    const total = results.length;
    const correct = results.filter(([, r]) => r.isCorrect).length;
    const wrong = total - correct;
    const acc = total > 0 ? Math.round((correct / total) * 100) : 0;

    document.getElementById('stat-total').textContent = total;
    document.getElementById('stat-correct').textContent = correct;
    document.getElementById('stat-acc').textContent = `${acc}%`;
    document.getElementById('stat-wrong').textContent = wrong;

    const wrap = document.getElementById('stat-by-type');
    wrap.innerHTML = '';
    QUESTION_TYPES.filter(t => t.id !== 'all').forEach(t => {
      const qs = allQuestions.filter(q => q.type === t.id);
      const ans = qs.filter(q => userState.results[q.id]);
      const ok = ans.filter(q => userState.results[q.id].isCorrect).length;
      const pct = ans.length > 0 ? Math.round((ok / ans.length) * 100) : 0;
      const row = document.createElement('div');
      row.className = 'space-y-1';
      row.innerHTML = `
        <div class="flex justify-between text-xs font-medium text-slate-700">
          <span>${h(t.label)}（共 ${qs.length} 題）</span>
          <span>已答 ${ans.length}・答對 ${ok}（${pct}%）</span>
        </div>
        <div class="h-2.5 bg-slate-100 rounded-full overflow-hidden">
          <div class="h-full bg-emerald-500 transition-all duration-300" style="width:${pct}%"></div>
        </div>
      `;
      wrap.appendChild(row);
    });
  }

  function generateTursoSeedSQL() {
    return core.buildSeedSql(allQuestions, lawsData, { includeSchema: true });
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function switchTab(tabId) {
    ['practice', 'laws', 'stats', 'plan', 'sprint', 'turso', 'admin'].forEach(id => {
      document.getElementById(`tab-${id}`).classList.toggle('hidden', id !== tabId);
    });
    document.querySelectorAll('.nav-btn').forEach(btn => {
      const active = btn.dataset.tab === tabId;
      btn.className = active
        ? 'nav-btn px-3 py-1.5 rounded-lg transition bg-amber-500 text-[#0f2942] font-semibold whitespace-nowrap'
        : 'nav-btn px-3 py-1.5 rounded-lg transition text-slate-200 hover:bg-white/10 whitespace-nowrap';
    });
    if (tabId === 'stats') renderStats();
    if (tabId === 'plan') renderPlan();
    if (tabId === 'sprint') renderSprint();
    if (tabId === 'admin') renderAdmin();
    if (tabId === 'practice') {
      const q = filteredQuestions[currentIndex];
      if (q && q.type === 'connect') requestAnimationFrame(() => drawConnectLines(q));
    }
    lucideRefresh();
  }

  function updateShuffleButton() {
    const btn = document.getElementById('btn-shuffle');
    btn.setAttribute('aria-pressed', String(shuffleMode));
    document.getElementById('shuffle-state').textContent = shuffleMode ? '開' : '關';
  }

  // =========================================================================
  // 9. 兩個月讀書計畫與衝刺分析
  // =========================================================================
  const PLAN_STORAGE_KEY = 'osh_study_plan_v1';
  const STUDY_WEEKS = [
    { week: 1, title: '第 1 週（Day 1–7）：職安法母法與職場霸凌專章', desc: '掌握總則、§6 責任、§22-1～22-3 霸凌防治、§37 通報與罰則', filterType: 'single' },
    { week: 2, title: '第 2 週（Day 8–14）：管理辦法、教育訓練與勞動檢查法', desc: '自動檢查、安衛委會、回訓週期與勞檢 §14/§22/§28/§33/§35', filterType: 'multi' },
    { week: 3, title: '第 3 週（Day 15–21）：設施規則（通路、機械、軌道與搬運）', desc: '工作台階梯、通道寬度、研磨機、衝剪機械、軌道車擋與堆放', filterType: 'tf' },
    { week: 4, title: '第 4 週（Day 22–28）：營造安全、電氣感電與高壓氣體', desc: '護欄 90/35-55/10/75、開挖 1.5m、漏電斷路器、停電 LOTO 與鋼瓶色標', filterType: 'blank' },
    { week: 5, title: '第 5 週（Day 29–35）：化學品通識、有害物預防與健康保護', desc: 'GHS 標示、SDS 16項、有機溶劑、缺氧 18%、健檢分級與保存年限', filterType: 'match' },
    { week: 6, title: '第 6 週（Day 36–42）：連連看／配合／排序／圖示弱項強化', desc: '集中攻克歷屆易失分之採樣介質、防爆分區、優先順序與現場看圖', filterType: 'connect' },
    { week: 7, title: '第 7 週（Day 43–50）：術科計算題全攻略', desc: 'FR/SR、噪音劑量、局排風量與動壓、ppm 換算、靜電放電能量', filterType: 'calc' },
    { week: 8, title: '第 8 週（Day 51–60）：全真混搭衝刺與錯題清零', desc: '針對錯題本與低正確率題型最後總複習，維持手感', filterType: 'all' },
  ];

  const TYPE_LABELS_ZH = {
    single: '單選題', multi: '複選題', tf: '是非題', blank: '填空題',
    match: '配對題', connect: '連連看', calc: '計算題', order: '排序題',
    image: '看圖回答', cloze: '配合題',
  };

  function loadPlanState() {
    try {
      const raw = localStorage.getItem(PLAN_STORAGE_KEY);
      if (raw) {
        const st = JSON.parse(raw);
        if (st && typeof st === 'object') {
          if (!parseLocalDate(st.startDate)) st.startDate = localDateStr();
          if (!st.checkedDays || typeof st.checkedDays !== 'object') st.checkedDays = {};
          return st;
        }
      }
    } catch (e) { /* 忽略 */ }
    return { startDate: localDateStr(), checkedDays: {} };
  }

  function savePlanState(st) {
    try { localStorage.setItem(PLAN_STORAGE_KEY, JSON.stringify(st)); } catch (e) { /* 忽略 */ }
  }

  function jumpToType(type) {
    switchTab('practice');
    const chip = document.querySelector(`.type-chip[data-type="${cssEscape(type)}"]`);
    if (chip) chip.click();
  }

  function renderPlan() {
    const st = loadPlanState();
    const dateInput = document.getElementById('plan-start-date');
    if (dateInput && !dateInput.dataset.bound) {
      dateInput.addEventListener('change', () => {
        if (!parseLocalDate(dateInput.value)) return;
        const cur = loadPlanState();
        cur.startDate = dateInput.value;
        savePlanState(cur);
        renderPlan();
      });
      dateInput.dataset.bound = '1';
    }
    if (dateInput) dateInput.value = st.startDate;

    const resetBtn = document.getElementById('plan-reset-btn');
    if (resetBtn && !resetBtn.dataset.bound) {
      resetBtn.addEventListener('click', () => {
        const cur = loadPlanState();
        cur.checkedDays = {};
        savePlanState(cur);
        renderPlan();
        showToast('已重設 60 天打卡紀錄');
      });
      resetBtn.dataset.bound = '1';
    }

    const qsList = allQuestions;
    const totalQ = qsList.length;
    const results = userState.results;
    const answeredCount = resultsInBank().length;
    const remainingQ = Math.max(0, totalQ - answeredCount);

    const start = parseLocalDate(st.startDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const elapsed = Math.round((today - start) / 86400000);
    const daysLeft = Math.max(1, 60 - Math.max(0, elapsed));
    const dailyPace = Math.ceil(remainingQ / daysLeft);
    const checkedCount = Object.values(st.checkedDays).filter(Boolean).length;
    const pct = totalQ ? Math.min(100, Math.round((answeredCount / totalQ) * 1000) / 10) : 0;

    document.getElementById('plan-days-left').textContent = `${daysLeft} 天`;
    document.getElementById('plan-answered-stat').textContent = `${answeredCount.toLocaleString()} / ${totalQ.toLocaleString()}`;
    document.getElementById('plan-daily-pace').textContent = `${dailyPace} 題/天`;
    document.getElementById('plan-checked-days').textContent = `${checkedCount} / 60 天`;
    document.getElementById('plan-overall-pct').textContent = `${pct}%`;
    document.getElementById('plan-overall-bar').style.width = `${pct}%`;

    const weeksEl = document.getElementById('plan-weeks-container');
    weeksEl.innerHTML = STUDY_WEEKS.map(w => {
      const pool = w.filterType === 'all' ? qsList : qsList.filter(q => q.type === w.filterType);
      const done = pool.filter(q => results[q.id] !== undefined).length;
      const ok = pool.filter(q => results[q.id] && results[q.id].isCorrect).length;
      const acc = done ? Math.round((ok / done) * 100) : 0;
      const wpct = pool.length ? Math.round((done / pool.length) * 100) : 0;
      return `
        <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div class="flex-1 min-w-[220px]">
            <div class="font-bold text-slate-900 text-sm">${h(w.title)}</div>
            <div class="text-xs text-slate-600 mt-0.5">${h(w.desc)}</div>
            <div class="mt-2 flex items-center gap-3 text-xs text-slate-500">
              <span>對應題數：${pool.length}</span>
              <span>已練：${done}（${wpct}%）</span>
              <span>正確率：${done ? acc + '%' : '--'}</span>
            </div>
            <div class="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mt-1.5">
              <div class="h-full bg-teal-600" style="width:${wpct}%"></div>
            </div>
          </div>
          <button type="button" data-plan-type="${h(w.filterType)}" class="plan-jump-btn px-3 py-1.5 rounded-lg bg-[#0f2942] hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap">
            開始練習 →
          </button>
        </div>
      `;
    }).join('');

    weeksEl.querySelectorAll('.plan-jump-btn').forEach(btn => {
      btn.addEventListener('click', () => jumpToType(btn.dataset.planType));
    });

    const gridEl = document.getElementById('plan-days-grid');
    let gridHtml = '';
    for (let d = 1; d <= 60; d++) {
      const checked = !!st.checkedDays[d];
      gridHtml += `<button type="button" data-day="${d}" class="day-cell py-2 rounded-lg text-xs font-semibold border transition ${
        checked
          ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
      }">D${d}${checked ? ' ✓' : ''}</button>`;
    }
    gridEl.innerHTML = gridHtml;
    gridEl.querySelectorAll('.day-cell').forEach(btn => {
      btn.addEventListener('click', () => {
        const day = btn.dataset.day;
        const cur = loadPlanState();
        cur.checkedDays[day] = !cur.checkedDays[day];
        savePlanState(cur);
        renderPlan();
      });
    });
  }

  function renderSprint() {
    const qsList = allQuestions;
    const results = userState.results;

    const catCounts = {};
    qsList.forEach(q => { catCounts[q.category] = (catCounts[q.category] || 0) + 1; });
    const topCats = Object.entries(catCounts).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const maxCat = topCats.length ? topCats[0][1] : 1;

    document.getElementById('sprint-topic-bars').innerHTML = topCats.map(([cat, cnt]) => {
      const w = Math.round((cnt / maxCat) * 100);
      const pct = qsList.length ? ((cnt / qsList.length) * 100).toFixed(1) : '0.0';
      return `
        <div>
          <div class="flex justify-between text-xs mb-1">
            <span class="font-medium text-slate-800">${h(cat)}</span>
            <span class="font-mono text-slate-600">${cnt} 題（${pct}%）</span>
          </div>
          <div class="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
            <div class="h-full bg-teal-600 rounded-full" style="width:${w}%"></div>
          </div>
        </div>
      `;
    }).join('');

    document.getElementById('sprint-type-diag').innerHTML = Object.keys(TYPE_LABELS_ZH).map(t => {
      const pool = qsList.filter(q => q.type === t);
      const done = pool.filter(q => results[q.id] !== undefined).length;
      const ok = pool.filter(q => results[q.id] && results[q.id].isCorrect).length;
      const acc = done ? Math.round((ok / done) * 100) : null;
      const weak = (acc !== null && acc < 70) || (done === 0 && ['match', 'connect', 'order', 'cloze', 'image', 'calc'].includes(t));
      const barColor = acc === null ? 'bg-slate-300' : (acc >= 80 ? 'bg-emerald-600' : (acc >= 60 ? 'bg-amber-500' : 'bg-rose-500'));
      return `
        <div class="p-2.5 rounded-lg border border-slate-200 bg-slate-50/60">
          <div class="flex items-center justify-between text-xs mb-1">
            <span class="font-semibold text-slate-800">${h(TYPE_LABELS_ZH[t])}（${pool.length} 題）${weak ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">優先加強</span>' : ''}</span>
            <span class="font-mono text-slate-600">已練 ${done} · ${acc === null ? '尚未作答' : '正確率 ' + acc + '%'}</span>
          </div>
          <div class="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
            <div class="h-full ${barColor} rounded-full" style="width:${acc === null ? 0 : acc}%"></div>
          </div>
        </div>
      `;
    }).join('');

    const sprintBtn = document.getElementById('btn-sprint-drill');
    if (sprintBtn && !sprintBtn.dataset.bound) {
      sprintBtn.addEventListener('click', () => {
        const wrongCount = resultsInBank().filter(([, r]) => !r.isCorrect).length;
        if (wrongCount > 0) {
          switchTab('practice');
          reviewWrongMode = true;
          currentIndex = 0;
          applyFilter();
        } else {
          jumpToType('match');
        }
        showToast('已進入弱項衝刺練習模式！');
      });
      sprintBtn.dataset.bound = '1';
    }
  }

  // =========================================================================
  // 10. 題庫管理：儲存邏輯（雲端 Turso 或本機瀏覽器）
  // =========================================================================
  function storageTarget() {
    return apiOnline && adminVerified ? 'cloud' : 'local';
  }

  async function adminCall(action, payload) {
    let r;
    try {
      r = await fetch(API_ADMIN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
        body: JSON.stringify(Object.assign({ action }, payload || {})),
      });
    } catch (e) {
      throw new Error('無法連線伺服器，請檢查網路');
    }
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) adminLogout(true);
    if (!r.ok) {
      const err = new Error(data.error || `伺服器錯誤（HTTP ${r.status}）`);
      err.details = data.details;
      throw err;
    }
    return data;
  }

  // 新增或更新多題；回傳 { added, updated, target }
  async function saveQuestions(list) {
    if (storageTarget() === 'cloud') {
      let added = 0, updated = 0;
      for (let i = 0; i < list.length; i += CLOUD_BATCH) {
        const r = await adminCall('saveQuestions', { questions: list.slice(i, i + CLOUD_BATCH) });
        added += r.added; updated += r.updated;
      }
      // 雲端已更新的題目，移除本機的舊修改，避免遮蔽雲端版本
      let localChanged = false;
      list.forEach(q => {
        if (localBank.questions[q.id]) { delete localBank.questions[q.id]; localChanged = true; }
        if (localBank.deleted.includes(q.id)) { localBank.deleted = localBank.deleted.filter(x => x !== q.id); localChanged = true; }
        invalidateQuestion(q.id);
      });
      if (localChanged) persistLocalBank();
      saveState();
      await loadFromApi(true);
      return { added, updated, target: 'cloud' };
    }

    const snapshot = JSON.stringify(localBank);
    const existing = new Set(allQuestions.map(q => q.id));
    let added = 0, updated = 0;
    list.forEach(q => {
      if (existing.has(q.id)) updated++; else added++;
      localBank.questions[q.id] = JSON.parse(JSON.stringify(q));
      localBank.deleted = localBank.deleted.filter(id => id !== q.id);
    });
    if (!persistLocalBank()) {
      localBank = JSON.parse(snapshot);
      throw new Error('瀏覽器儲存空間不足（圖片太大或題目太多）。請縮小圖片，或登入雲端管理改存到資料庫。');
    }
    list.forEach(q => invalidateQuestion(q.id));
    saveState();
    rebuildBank();
    refreshAllViews();
    return { added, updated, target: 'local' };
  }

  async function deleteQuestion(id) {
    let deletedAttempts = 0;
    if (storageTarget() === 'cloud' && serverBaseIds.has(id)) {
      const r = await adminCall('deleteQuestion', { id });
      deletedAttempts = r.deletedAttempts || 0;
      delete localBank.questions[id];
      localBank.deleted = localBank.deleted.filter(x => x !== id);
      persistLocalBank();
      invalidateQuestion(id);
      saveState();
      await loadFromApi(true);
      return { deletedAttempts, target: 'cloud' };
    }
    delete localBank.questions[id];
    if (baseQuestions.some(q => q.id === id) && !localBank.deleted.includes(id)) localBank.deleted.push(id);
    persistLocalBank();
    invalidateQuestion(id);
    saveState();
    rebuildBank();
    refreshAllViews();
    return { deletedAttempts, target: 'local' };
  }

  async function saveRegulation(reg) {
    if (storageTarget() === 'cloud') {
      const r = await adminCall('saveRegulation', { regulation: reg });
      await loadFromApi(true);
      return r.id;
    }
    const list = JSON.parse(JSON.stringify(localBank.regulations || baseLaws));
    let id = reg.id;
    if (id) {
      const idx = list.findIndex(l => l.id === id);
      if (idx === -1) throw new Error('找不到法規卡');
      list[idx] = Object.assign({}, reg);
    } else {
      id = list.reduce((m, l) => Math.max(m, l.id || 0), 0) + 1;
      list.push(Object.assign({}, reg, { id }));
    }
    const prev = localBank.regulations;
    localBank.regulations = list;
    if (!persistLocalBank()) { localBank.regulations = prev; throw new Error('瀏覽器儲存空間不足'); }
    rebuildBank();
    refreshAllViews();
    return id;
  }

  async function deleteRegulation(id) {
    if (storageTarget() === 'cloud') {
      await adminCall('deleteRegulation', { id });
      await loadFromApi(true);
      return;
    }
    localBank.regulations = (localBank.regulations || baseLaws).filter(l => l.id !== id);
    persistLocalBank();
    rebuildBank();
    refreshAllViews();
  }

  // =========================================================================
  // 11. 題庫管理：畫面
  // =========================================================================
  const TYPE_SHORT = { single: '單選', multi: '複選', tf: '是非', blank: '填空', match: '配對', connect: '連連看', calc: '計算', order: '排序', image: '看圖', cloze: '配合' };
  let editingId = null;       // 正在編輯的題號；null 表示新增
  let idAuto = true;          // 題號是否由系統自動產生
  let qfImageData = '';       // 上傳圖片的 data URI
  let editingLawId = null;

  const $ = id => document.getElementById(id);

  function updateAdminMode() {
    const el = $('admin-mode');
    if (!el) return;
    const cloud = storageTarget() === 'cloud';
    el.className = `text-xs font-medium px-3 py-2 rounded-lg ${cloud ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-700'}`;
    el.textContent = cloud
      ? '儲存位置：雲端 Turso 資料庫（已登入管理）。新增或修改的內容所有使用者約 1 分鐘內可見。'
      : apiOnline
        ? '儲存位置：本機瀏覽器（僅自己可見）。登入管理密碼後可直接寫入雲端資料庫。'
        : '儲存位置：本機瀏覽器（僅自己可見）。目前未連線 API，無法登入雲端管理。';
    $('admin-login-form').classList.toggle('hidden', adminVerified);
    $('admin-logout-btn').classList.toggle('hidden', !adminVerified);

    const nq = Object.keys(localBank.questions).length;
    const nd = localBank.deleted.length;
    const lc = $('local-changes');
    const has = nq || nd || localBank.regulations;
    lc.classList.toggle('hidden', !has);
    if (has) {
      const parts = [];
      if (nq) parts.push(`自訂／修改 ${nq} 題`);
      if (nd) parts.push(`隱藏 ${nd} 題`);
      if (localBank.regulations) parts.push('法規卡已修改');
      $('local-changes-text').textContent = `本機變更（僅此瀏覽器）：${parts.join('、')}。可用「Turso & 題庫」分頁下載 JSON 備份。`;
    }
  }

  async function adminLogin(token) {
    if (!apiOnline) throw new Error('目前無法連線 API，請部署後再登入（或在本機執行 npm run dev）');
    adminToken = token;
    adminVerified = false;
    await adminCall('verify');
    adminVerified = true;
    try { sessionStorage.setItem(ADMIN_TOKEN_KEY, token); } catch (e) { /* 忽略 */ }
    updateAdminMode();
  }

  function adminLogout(expired) {
    adminToken = '';
    adminVerified = false;
    try { sessionStorage.removeItem(ADMIN_TOKEN_KEY); } catch (e) { /* 忽略 */ }
    updateAdminMode();
    if (expired) showToast('管理密碼無效或已變更，請重新登入');
  }

  function renderAdmin() {
    updateAdminMode();
    const cats = Array.from(new Set(allQuestions.map(q => q.category))).sort();
    $('qf-category-list').innerHTML = cats.map(c => `<option value="${h(c)}"></option>`).join('');
    renderAdminSearch();
    renderAdminLaws();
    if (editingId && !allQuestions.some(q => q.id === editingId)) newQuestionForm();
    if (!editingId && idAuto) $('qf-id').value = core.nextQuestionId(allQuestions, $('qf-type').value);
  }

  function renderAdminSearch() {
    const kw = $('admin-search').value.trim().toLowerCase();
    let list;
    let note;
    if (!kw) {
      list = allQuestions.slice(-20).reverse();
      note = '最近加入的 20 題（輸入關鍵字搜尋全部題目）';
    } else {
      const matched = allQuestions.filter(q =>
        q.id.toLowerCase().includes(kw) || q.prompt.toLowerCase().includes(kw) ||
        q.category.toLowerCase().includes(kw) || (q.source || '').toLowerCase().includes(kw));
      list = matched.slice(0, 50);
      note = `找到 ${matched.length} 題${matched.length > 50 ? '（顯示前 50 題）' : ''}`;
    }
    const localIds = new Set(Object.keys(localBank.questions));
    $('admin-search-results').innerHTML = `<p class="text-xs text-slate-500">${h(note)}</p>` + list.map(q => `
      <button type="button" data-edit-id="${h(q.id)}" class="admin-edit w-full text-left p-2.5 rounded-lg border ${q.id === editingId ? 'border-amber-400 bg-amber-50' : 'border-slate-200 bg-white hover:border-slate-400'} space-y-1">
        <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span class="font-mono font-semibold text-slate-700">${h(q.id)}</span>
          <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${h(TYPE_SHORT[q.type])}</span>
          ${q.source ? `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800">${h(q.source)}</span>` : ''}
          ${localIds.has(q.id) ? '<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">本機</span>' : ''}
        </div>
        <div class="text-xs text-slate-700 line-clamp-2">${h(q.prompt)}</div>
      </button>`).join('');
    $('admin-search-results').querySelectorAll('.admin-edit').forEach(btn => {
      btn.addEventListener('click', () => editQuestionForm(btn.dataset.editId));
    });
  }

  function showTypeGroups(type) {
    document.querySelectorAll('#question-form .qf-group').forEach(el => {
      el.classList.toggle('hidden', !el.dataset.types.split(' ').includes(type));
    });
  }

  function setImagePreview(src) {
    const img = $('qf-image-preview');
    if (src && core.isSafeImageSrc(src)) { img.src = src; img.classList.remove('hidden'); }
    else { img.removeAttribute('src'); img.classList.add('hidden'); }
  }

  function setFormError(msg) {
    const el = $('qf-error');
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
  }

  function fillForm(f) {
    $('qf-type').value = f.type;
    $('qf-id').value = f.id;
    $('qf-source').value = f.source || '';
    $('qf-category').value = f.category || '';
    $('qf-prompt').value = f.prompt || '';
    $('qf-options').value = f.options || '';
    $('qf-answer-letters').value = ['single', 'multi', 'image'].includes(f.type) ? (f.answer || '') : '';
    $('qf-answer-tf').value = f.type === 'tf' && f.answer ? f.answer : '是';
    qfImageData = f.imageSrc && f.imageSrc.startsWith('data:') ? f.imageSrc : '';
    $('qf-image-src').value = qfImageData ? '' : (f.imageSrc || '');
    $('qf-image-file').value = '';
    $('qf-image-alt').value = f.imageAlt || '';
    setImagePreview(f.imageSrc);
    $('qf-accepted').value = f.accepted || '';
    $('qf-placeholder').value = f.placeholder || '';
    $('qf-pairs').value = f.pairs || '';
    $('qf-extra-right').value = f.extraRight || '';
    $('qf-fields').value = f.fields || '';
    $('qf-order').value = f.order || '';
    $('qf-bank').value = f.bank || '';
    $('qf-cloze-items').value = f.clozeItems || '';
    $('qf-lawref').value = f.lawRef || '';
    $('qf-explanation').value = f.explanation || '';
    showTypeGroups(f.type);
  }

  function readForm() {
    const type = $('qf-type').value;
    return {
      type,
      id: $('qf-id').value,
      source: $('qf-source').value,
      category: $('qf-category').value,
      prompt: $('qf-prompt').value,
      options: $('qf-options').value,
      answer: type === 'tf' ? $('qf-answer-tf').value : $('qf-answer-letters').value,
      imageSrc: qfImageData || $('qf-image-src').value,
      imageAlt: $('qf-image-alt').value,
      accepted: $('qf-accepted').value,
      placeholder: $('qf-placeholder').value,
      pairs: $('qf-pairs').value,
      extraRight: $('qf-extra-right').value,
      fields: $('qf-fields').value,
      order: $('qf-order').value,
      bank: $('qf-bank').value,
      clozeItems: $('qf-cloze-items').value,
      lawRef: $('qf-lawref').value,
      explanation: $('qf-explanation').value,
    };
  }

  function setEditMode(id) {
    editingId = id;
    const editing = Boolean(id);
    $('qf-title').textContent = editing ? `編輯題目 ${id}` : '新增題目';
    $('qf-mode-badge').textContent = editing ? '編輯' : '新增';
    $('qf-mode-badge').className = `text-[11px] font-semibold px-2 py-0.5 rounded ${editing ? 'bg-sky-100 text-sky-800' : 'bg-emerald-100 text-emerald-800'}`;
    $('qf-id').readOnly = editing;
    $('qf-type').disabled = editing;
    ['qf-delete', 'qf-practice', 'qf-duplicate'].forEach(b => $(b).classList.toggle('hidden', !editing));
    setFormError('');
  }

  function newQuestionForm(type) {
    const t = type || $('qf-type').value || 'single';
    const blank = { type: t, id: core.nextQuestionId(allQuestions, t), category: $('qf-category').value };
    idAuto = true;
    fillForm(blank);
    setEditMode(null);
    renderAdminSearch();
  }

  function editQuestionForm(id) {
    const q = allQuestions.find(x => x.id === id);
    if (!q) return;
    idAuto = false;
    fillForm(editor.toForm(q));
    setEditMode(id);
    renderAdminSearch();
    $('question-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function jumpToQuestion(id) {
    reviewWrongMode = false;
    activeFilter = 'all';
    applyFilter();
    const idx = filteredQuestions.findIndex(q => q.id === id);
    if (idx >= 0) { currentIndex = idx; renderProgress(); renderQuestion(); }
    switchTab('practice');
  }

  function renderAdminLaws() {
    const list = $('admin-law-list');
    list.innerHTML = lawsData.map(l => `
      <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
        <div class="flex items-start justify-between gap-2">
          <div class="text-sm font-bold text-[#0f2942]">${h(l.title)}</div>
          <span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 text-amber-800 shrink-0">${h(l.tag)}</span>
        </div>
        <div class="text-xs text-slate-500">共 ${l.points.length} 條重點</div>
        <div class="flex gap-2 pt-1">
          <button type="button" data-law-edit="${l.id}" class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium hover:bg-slate-50">編輯</button>
          <button type="button" data-law-del="${l.id}" class="px-2.5 py-1 rounded-lg border border-rose-200 bg-white text-rose-700 text-xs font-medium hover:bg-rose-50">刪除</button>
        </div>
      </div>`).join('') || '<p class="text-sm text-slate-500">目前沒有法規卡。</p>';
    list.querySelectorAll('[data-law-edit]').forEach(b => b.addEventListener('click', () => openLawForm(Number(b.dataset.lawEdit))));
    list.querySelectorAll('[data-law-del]').forEach(b => b.addEventListener('click', async () => {
      const law = lawsData.find(l => l.id === Number(b.dataset.lawDel));
      if (!law || !window.confirm(`確定刪除法規卡「${law.title}」？`)) return;
      try {
        await deleteRegulation(law.id);
        if (editingLawId === law.id) closeLawForm();
        showToast('已刪除法規卡');
      } catch (e) { showToast(`刪除失敗：${e.message}`); }
    }));
  }

  function openLawForm(id) {
    const law = id ? lawsData.find(l => l.id === id) : null;
    editingLawId = law ? law.id : null;
    $('lf-title').value = law ? law.title : '';
    $('lf-tag').value = law ? law.tag : '';
    $('lf-points').value = law ? law.points.join('\n') : '';
    $('lf-error').classList.add('hidden');
    $('law-form').classList.remove('hidden');
    $('lf-title').focus();
  }

  function closeLawForm() {
    editingLawId = null;
    $('law-form').classList.add('hidden');
  }

  function bindAdmin() {
    $('btn-go-admin').addEventListener('click', () => switchTab('admin'));
    $('admin-login-form').addEventListener('submit', async e => {
      e.preventDefault();
      const token = $('admin-token').value.trim();
      if (!token) return;
      $('admin-login-btn').disabled = true;
      try {
        await adminLogin(token);
        $('admin-token').value = '';
        showToast('已登入雲端管理，之後的變更會寫入 Turso 資料庫');
      } catch (err) {
        adminToken = '';
        showToast(`登入失敗：${err.message}`);
      } finally {
        $('admin-login-btn').disabled = false;
      }
    });
    $('admin-logout-btn').addEventListener('click', () => { adminLogout(false); showToast('已登出，之後的變更會存在本機'); });
    $('btn-clear-local').addEventListener('click', () => {
      if (!window.confirm('確定清除此瀏覽器中所有自訂／修改的題目與法規？此動作無法復原。')) return;
      Object.keys(localBank.questions).forEach(invalidateQuestion);
      localBank = { questions: {}, deleted: [], regulations: null };
      persistLocalBank();
      saveState();
      rebuildBank();
      newQuestionForm();
      refreshAllViews();
      showToast('已清除本機變更');
    });

    $('admin-search').addEventListener('input', renderAdminSearch);
    $('btn-new-question').addEventListener('click', () => { newQuestionForm(); $('qf-prompt').focus(); });
    $('qf-type').addEventListener('change', () => {
      showTypeGroups($('qf-type').value);
      if (!editingId && idAuto) $('qf-id').value = core.nextQuestionId(allQuestions, $('qf-type').value);
    });
    $('qf-id').addEventListener('input', () => { idAuto = false; });
    $('qf-reset').addEventListener('click', () => newQuestionForm());
    $('qf-duplicate').addEventListener('click', () => {
      const type = $('qf-type').value;
      setEditMode(null);
      idAuto = true;
      $('qf-id').value = core.nextQuestionId(allQuestions, type);
      showToast('已複製內容，請修改後儲存為新題目');
    });
    $('qf-practice').addEventListener('click', () => { if (editingId) jumpToQuestion(editingId); });
    $('qf-delete').addEventListener('click', async () => {
      if (!editingId) return;
      const cloud = storageTarget() === 'cloud' && serverBaseIds.has(editingId);
      const msg = cloud
        ? `確定從雲端資料庫刪除 ${editingId}？此題的作答紀錄也會一併刪除，且無法復原。`
        : `確定刪除 ${editingId}？（僅在此瀏覽器中隱藏或移除）`;
      if (!window.confirm(msg)) return;
      try {
        const id = editingId;
        await deleteQuestion(id);
        newQuestionForm();
        showToast(`已刪除 ${id}`);
      } catch (e) { setFormError(`刪除失敗：${e.message}`); }
    });

    $('qf-image-file').addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { setFormError('只接受 PNG、JPG、WebP、GIF 圖片'); e.target.value = ''; return; }
      if (file.size > 700 * 1024) { setFormError('圖片超過 700 KB，請先壓縮或縮小尺寸'); e.target.value = ''; return; }
      const reader = new FileReader();
      reader.onload = ev => {
        qfImageData = String(ev.target.result);
        $('qf-image-src').value = '';
        setImagePreview(qfImageData);
        setFormError('');
      };
      reader.readAsDataURL(file);
    });
    $('qf-image-src').addEventListener('input', e => {
      qfImageData = '';
      $('qf-image-file').value = '';
      setImagePreview(e.target.value.trim());
    });

    $('question-form').addEventListener('submit', async e => {
      e.preventDefault();
      const previous = editingId ? allQuestions.find(q => q.id === editingId) : null;
      const result = editor.fromForm(readForm(), previous);
      if (result.error) { setFormError(result.error); return; }
      const q = result.question;
      if (!editingId && allQuestions.some(x => x.id === q.id)) {
        setFormError(`題號 ${q.id} 已存在，請改用其他題號（或搜尋該題後編輯）`);
        return;
      }
      $('qf-save').disabled = true;
      try {
        idAuto = false;
        const r = await saveQuestions([q]);
        $('qf-id').value = q.id;
        setEditMode(q.id);
        renderAdminSearch();
        showToast(`${r.added ? '已新增' : '已更新'} ${q.id}（${r.target === 'cloud' ? '雲端資料庫' : '本機瀏覽器'}）`);
      } catch (err) {
        if (!editingId) idAuto = true;
        setFormError(`儲存失敗：${err.message}${err.details ? '\n' + err.details.join('\n') : ''}`);
      } finally {
        $('qf-save').disabled = false;
      }
    });

    $('btn-new-law').addEventListener('click', () => openLawForm(null));
    $('lf-cancel').addEventListener('click', closeLawForm);
    $('law-form').addEventListener('submit', async e => {
      e.preventDefault();
      const reg = {
        title: $('lf-title').value.trim(),
        tag: $('lf-tag').value.trim(),
        points: editor.lines($('lf-points').value),
      };
      if (editingLawId) reg.id = editingLawId;
      const err = core.validateRegulation(reg);
      const errEl = $('lf-error');
      if (err) { errEl.textContent = err; errEl.classList.remove('hidden'); return; }
      try {
        await saveRegulation(reg);
        closeLawForm();
        showToast(reg.id ? '已更新法規卡' : '已新增法規卡');
      } catch (ex) {
        errEl.textContent = `儲存失敗：${ex.message}`;
        errEl.classList.remove('hidden');
      }
    });

    $('btn-export-laws').addEventListener('click', () => {
      downloadFile('regulations.json', JSON.stringify(lawsData, null, 2), 'application/json');
      showToast('已下載法規 JSON');
    });
  }

  // 批次匯入：先在前端逐題驗證，再寫入目前的儲存位置
  async function importQuestionFile(parsed) {
    if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('JSON 必須為非空陣列');
    const seen = new Set();
    const valid = [];
    const errors = [];
    parsed.forEach((raw, n) => {
      const err = core.validateQuestion(raw);
      if (err) { errors.push(`第 ${n + 1} 筆：${err}`); return; }
      if (seen.has(raw.id)) { errors.push(`第 ${n + 1} 筆：檔案內題號 ${raw.id} 重複`); return; }
      seen.add(raw.id);
      valid.push(raw);
    });
    const r = valid.length ? await saveQuestions(valid) : { added: 0, updated: 0, target: storageTarget() };
    return { added: r.added, replaced: r.updated, skipped: errors.length, errors, target: r.target };
  }

  // =========================================================================
  // 12. 初始化與事件綁定
  // =========================================================================
  function init() {
    loadSavedState();
    loadLocalBank();
    rebuildBank();
    try { adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''; } catch (e) { adminToken = ''; }
    bindAdmin();
    newQuestionForm('single');
    document.getElementById('sql-preview').textContent = core.SCHEMA_SQL;

    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.getElementById('btn-jump-import').addEventListener('click', () => switchTab('turso'));

    document.getElementById('btn-prev').addEventListener('click', () => {
      if (currentIndex > 0) { currentIndex--; renderProgress(); renderQuestion(); }
    });
    document.getElementById('btn-next').addEventListener('click', () => {
      if (currentIndex < filteredQuestions.length - 1) { currentIndex++; renderProgress(); renderQuestion(); }
    });
    document.getElementById('btn-shuffle').addEventListener('click', () => {
      shuffleMode = !shuffleMode;
      currentIndex = 0;
      updateShuffleButton();
      applyFilter();
      showToast(shuffleMode ? '已開啟隨機出題（切換題型時仍維持隨機）' : '已恢復依題號順序');
    });
    document.getElementById('btn-review-wrong').addEventListener('click', () => {
      reviewWrongMode = !reviewWrongMode;
      currentIndex = 0;
      applyFilter();
      showToast(reviewWrongMode ? '已切換至錯題複習模式' : '已返回一般練習模式');
    });
    document.getElementById('law-search').addEventListener('input', e => renderLaws(e.target.value));
    document.getElementById('btn-reset-stats').addEventListener('click', () => {
      if (!window.confirm('確定要清除所有作答紀錄嗎？此動作無法復原。')) return;
      userState.results = {};
      userState.drafts = {};
      saveState();
      renderProgress();
      renderStats();
      renderQuestion();
      showToast('已重設所有作答紀錄');
    });

    function fallbackCopy(text) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      showToast(ok ? '已複製完整 Turso SQL' : '複製失敗，請改用「下載 Turso SQL」');
    }

    document.getElementById('btn-copy-sql').addEventListener('click', () => {
      const text = generateTursoSeedSQL();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast('已複製完整 Turso Schema + Seed SQL')).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    });

    document.getElementById('btn-export-json').addEventListener('click', () => {
      downloadFile('osh_questions.json', JSON.stringify(allQuestions, null, 2), 'application/json');
      showToast('已下載題庫 JSON');
    });
    document.getElementById('btn-export-sql').addEventListener('click', () => {
      downloadFile('turso_seed.sql', generateTursoSeedSQL(), 'application/sql');
      showToast('已下載 Turso SQL');
    });

    document.getElementById('json-file-input').addEventListener('change', e => {
      const file = e.target.files[0];
      const status = document.getElementById('import-status');
      if (!file) return;
      if (file.size > MAX_IMPORT_BYTES) {
        status.textContent = '匯入失敗：檔案超過 20 MB';
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = async ev => {
        status.textContent = '匯入中…';
        try {
          const r = await importQuestionFile(JSON.parse(ev.target.result));
          let msg = `匯入完成（${r.target === 'cloud' ? '雲端資料庫' : '本機瀏覽器'}）：新增 ${r.added} 題、覆蓋更新 ${r.replaced} 題、略過 ${r.skipped} 題；目前題庫共 ${allQuestions.length} 題。`;
          if (r.errors.length) msg += `\n略過原因（前 3 筆）：\n${r.errors.slice(0, 3).join('\n')}`;
          status.textContent = msg;
          showToast(r.added + r.replaced > 0 ? '題庫匯入成功！' : '沒有匯入任何題目');
        } catch (err) {
          status.textContent = `匯入失敗：${err.message}${err.details ? '\n' + err.details.slice(0, 3).join('\n') : ''}`;
        }
        e.target.value = '';
      };
      reader.onerror = () => { status.textContent = '匯入失敗：無法讀取檔案'; };
      reader.readAsText(file);
    });

    window.addEventListener('resize', () => {
      const q = filteredQuestions[currentIndex];
      if (q && q.type === 'connect') drawConnectLines(q);
    });

    updateShuffleButton();
    renderLaws();
    applyFilter();
    renderStats();
    lucideRefresh();
    loadFromApi().then(async () => {
      // 同一分頁重新整理後，自動以先前的管理密碼重新登入
      if (adminToken && apiOnline) {
        try { await adminLogin(adminToken); } catch (e) { adminLogout(false); }
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
