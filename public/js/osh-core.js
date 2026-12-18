/*
 * OSH 共用核心模組（瀏覽器與伺服器共用同一份程式）
 * - 瀏覽器：以 <script src="js/osh-core.js"> 載入，提供 window.OSHCore
 * - Node / Vercel / Cloudflare：`import "../public/js/osh-core.js"` 後使用 globalThis.OSHCore
 *
 * 內容：HTML 轉義、題目格式驗證、題目 <-> 資料庫列轉換、批改、Seed SQL 產生。
 */
(function (root) {
  'use strict';

  var TYPES = ['single', 'multi', 'tf', 'blank', 'match', 'connect', 'calc', 'order', 'image', 'cloze'];

  // 各題型題號前綴（沿用原題庫命名：S01、MA01、CN01…）
  var ID_PREFIX = { single: 'S', multi: 'M', tf: 'T', blank: 'B', match: 'MA', connect: 'CN', calc: 'C', order: 'O', image: 'I', cloze: 'CL' };
  var MAX_IMAGE_SRC_LENGTH = 1000000; // data URI 約 730 KB 圖片

  var SCHEMA_SQL = [
    '-- Turso (libSQL / SQLite) 職業安全衛生乙級管理員考題資料庫 Schema',
    '-- 本檔由 scripts/build.mjs 自 public/js/osh-core.js 產生，請勿手動修改。',
    'CREATE TABLE IF NOT EXISTS questions (',
    '  id TEXT PRIMARY KEY,',
    "  type TEXT NOT NULL CHECK (type IN ('single','multi','tf','blank','match','connect','calc','order','image','cloze')),",
    '  category TEXT NOT NULL,',
    '  prompt TEXT NOT NULL,',
    '  payload_json TEXT NOT NULL,   -- 題目顯示所需資料（選項、配對項目、圖片路徑…），不含答案',
    '  answer_json TEXT NOT NULL,    -- 正確答案（JSON），伺服器批改用',
    '  law_ref TEXT,',
    '  explanation TEXT,',
    '  difficulty INTEGER DEFAULT 2,',
    "  created_at TEXT DEFAULT (datetime('now'))",
    ');',
    '',
    'CREATE INDEX IF NOT EXISTS idx_questions_type ON questions(type);',
    'CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category);',
    '',
    'CREATE TABLE IF NOT EXISTS regulations (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  title TEXT NOT NULL,',
    '  tag TEXT NOT NULL,',
    '  points_json TEXT NOT NULL,',
    "  updated_at TEXT DEFAULT (datetime('now'))",
    ');',
    '',
    'CREATE TABLE IF NOT EXISTS quiz_attempts (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  session_id TEXT NOT NULL,',
    '  question_id TEXT NOT NULL,',
    '  user_answer_json TEXT,',
    '  is_correct INTEGER NOT NULL,  -- 0 或 1，由伺服器批改',
    "  answered_at TEXT DEFAULT (datetime('now')),",
    '  FOREIGN KEY (question_id) REFERENCES questions(id)',
    ');',
    '',
    'CREATE INDEX IF NOT EXISTS idx_attempts_session ON quiz_attempts(session_id);',
    'CREATE INDEX IF NOT EXISTS idx_attempts_question ON quiz_attempts(question_id);'
  ].join('\n');

  // 題目共通欄位（不屬於 payload / answer）
  var BASE_KEYS = ['id', 'type', 'category', 'prompt', 'lawRef', 'explanation', 'difficulty'];

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isStr(v) { return typeof v === 'string'; }
  function isNonEmptyStr(v) { return typeof v === 'string' && v.trim() !== ''; }
  function isInt(v) { return Number.isInteger(v); }
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // ---------------------------------------------------------------------------
  // HTML 轉義：所有插入 innerHTML 的動態文字都必須經過此函式
  // ---------------------------------------------------------------------------
  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 圖片來源白名單：站內相對路徑、https、或點陣/SVG 的 base64 data URI
  function isSafeImageSrc(src) {
    if (!isNonEmptyStr(src)) return false;
    var s = src.trim();
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return true;
    if (/^https:\/\//i.test(s)) return true;
    if (/^\/\//.test(s)) return false;            // protocol-relative
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false; // javascript:, http:, file: …
    return /^[A-Za-z0-9_./-]+$/.test(s) && s.indexOf('..') === -1;
  }

  // ---------------------------------------------------------------------------
  // 題目格式驗證：回傳錯誤訊息字串，格式正確則回傳 null
  // ---------------------------------------------------------------------------
  function validateQuestion(q) {
    if (!isObj(q)) return '題目必須是物件';
    if (!isNonEmptyStr(q.id) || q.id.length > 64 || !/^[A-Za-z0-9_-]+$/.test(q.id)) return 'id 格式錯誤（僅限英數字、底線、連字號，最長 64 字）';
    if (TYPES.indexOf(q.type) === -1) return q.id + '：未知題型 ' + String(q.type);
    if (!isNonEmptyStr(q.prompt)) return q.id + '：缺少 prompt';
    if (!isNonEmptyStr(q.category)) return q.id + '：缺少 category';
    if (q.explanation !== undefined && !isStr(q.explanation)) return q.id + '：explanation 必須是字串';
    if (q.lawRef !== undefined && q.lawRef !== null && !isStr(q.lawRef)) return q.id + '：lawRef 必須是字串';
    if (q.source !== undefined && (!isStr(q.source) || q.source.length > 100)) return q.id + '：source（考題來源）必須是 100 字以內的字串';
    if (q.difficulty !== undefined && (!isInt(q.difficulty) || q.difficulty < 1 || q.difficulty > 5)) return q.id + '：difficulty 必須是 1–5 的整數';
    if (q.prompt.length > 5000 || (q.explanation && q.explanation.length > 10000)) return q.id + '：題目或解析過長';
    var t = q.type, i;

    if (t === 'single' || t === 'image' || t === 'multi') {
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6 || !q.options.every(isStr)) return q.id + '：options 必須是 2–6 個字串';
      if (t === 'multi') {
        if (!Array.isArray(q.answer) || q.answer.length === 0) return q.id + '：複選題 answer 必須是非空陣列';
        for (i = 0; i < q.answer.length; i++) if (!isInt(q.answer[i]) || q.answer[i] < 0 || q.answer[i] >= q.options.length) return q.id + '：answer 索引超出範圍';
        if (new Set(q.answer).size !== q.answer.length) return q.id + '：answer 有重複索引';
      } else if (!isInt(q.answer) || q.answer < 0 || q.answer >= q.options.length) {
        return q.id + '：answer 索引超出範圍';
      }
      if (t === 'image') {
        if (!isSafeImageSrc(q.imageSrc)) return q.id + '：imageSrc 不是允許的圖片來源';
        if (q.imageSrc.length > MAX_IMAGE_SRC_LENGTH) return q.id + '：圖片過大（上限約 700 KB），請壓縮後再上傳';
        if (q.imageAlt !== undefined && !isStr(q.imageAlt)) return q.id + '：imageAlt 必須是字串';
      }
    } else if (t === 'tf') {
      if (typeof q.answer !== 'boolean') return q.id + '：是非題 answer 必須是 true/false';
    } else if (t === 'blank') {
      if (!Array.isArray(q.acceptedAnswers) || q.acceptedAnswers.length === 0 || !q.acceptedAnswers.every(function (a) { return isStr(a) || isNum(a); })) return q.id + '：acceptedAnswers 必須是非空陣列';
      if (q.placeholder !== undefined && !isStr(q.placeholder)) return q.id + '：placeholder 必須是字串';
    } else if (t === 'match') {
      if (!Array.isArray(q.leftItems) || q.leftItems.length === 0) return q.id + '：缺少 leftItems';
      if (!Array.isArray(q.rightOptions) || q.rightOptions.length === 0 || !q.rightOptions.every(isStr)) return q.id + '：缺少 rightOptions';
      if (!isObj(q.answerMap)) return q.id + '：缺少 answerMap';
      for (i = 0; i < q.leftItems.length; i++) {
        var li = q.leftItems[i];
        if (!isObj(li) || (!isStr(li.id) && !isInt(li.id)) || !isStr(li.text)) return q.id + '：leftItems 格式錯誤';
        var v = q.answerMap[String(li.id)];
        if (!isInt(v) || v < 0 || v >= q.rightOptions.length) return q.id + '：answerMap 與 rightOptions 不一致';
      }
    } else if (t === 'connect') {
      if (!Array.isArray(q.leftItems) || q.leftItems.length === 0 || !Array.isArray(q.rightItems) || q.rightItems.length === 0) return q.id + '：缺少 leftItems / rightItems';
      if (!isObj(q.answerMap)) return q.id + '：缺少 answerMap';
      var rids = {};
      for (i = 0; i < q.rightItems.length; i++) {
        var ri = q.rightItems[i];
        if (!isObj(ri) || !isNonEmptyStr(ri.id) || !isStr(ri.text)) return q.id + '：rightItems 格式錯誤';
        rids[ri.id] = true;
      }
      for (i = 0; i < q.leftItems.length; i++) {
        var l = q.leftItems[i];
        if (!isObj(l) || !isNonEmptyStr(l.id) || !isStr(l.text)) return q.id + '：leftItems 格式錯誤';
        if (!rids[q.answerMap[l.id]]) return q.id + '：answerMap 與 rightItems 不一致';
      }
    } else if (t === 'calc') {
      if (!Array.isArray(q.fields) || q.fields.length === 0) return q.id + '：缺少 fields';
      for (i = 0; i < q.fields.length; i++) {
        var f = q.fields[i];
        if (!isObj(f) || !isNonEmptyStr(f.key) || !isStr(f.label) || !isNum(f.expected) || !isNum(f.tolerance) || f.tolerance < 0) return q.id + '：fields 格式錯誤（需 key/label/expected/tolerance）';
        if (f.unit !== undefined && !isStr(f.unit)) return q.id + '：fields.unit 必須是字串';
      }
    } else if (t === 'order') {
      if (!Array.isArray(q.initialOrder) || !Array.isArray(q.correctOrder) || q.initialOrder.length < 2) return q.id + '：缺少 initialOrder / correctOrder';
      if (!q.initialOrder.every(isStr) || !q.correctOrder.every(isStr)) return q.id + '：排序項目必須是字串';
      if (q.initialOrder.slice().sort().join('\u0000') !== q.correctOrder.slice().sort().join('\u0000')) return q.id + '：initialOrder 與 correctOrder 項目不一致';
    } else if (t === 'cloze') {
      if (!Array.isArray(q.bank) || q.bank.length === 0 || !Array.isArray(q.subItems) || q.subItems.length === 0) return q.id + '：缺少 bank / subItems';
      var codes = {};
      for (i = 0; i < q.bank.length; i++) {
        var b = q.bank[i];
        if (!isObj(b) || !isNonEmptyStr(b.code) || !isStr(b.label)) return q.id + '：bank 格式錯誤';
        codes[b.code] = true;
      }
      for (i = 0; i < q.subItems.length; i++) {
        var s = q.subItems[i];
        if (!isObj(s) || !isNonEmptyStr(s.id) || !isStr(s.text) || !codes[s.expected]) return q.id + '：subItems 格式錯誤或 expected 不在 bank 中';
      }
    }
    return null;
  }

  // 法規速查卡驗證
  function validateRegulation(r) {
    if (!isObj(r)) return '法規卡必須是物件';
    if (r.id !== undefined && r.id !== null && (!isInt(r.id) || r.id < 1)) return '法規卡 id 必須是正整數';
    if (!isNonEmptyStr(r.title) || r.title.length > 200) return '法規卡標題必填（200 字以內）';
    if (!isNonEmptyStr(r.tag) || r.tag.length > 50) return '法規卡標籤必填（50 字以內）';
    if (!Array.isArray(r.points) || r.points.length === 0 || r.points.length > 50) return '法規卡重點需 1–50 條';
    for (var i = 0; i < r.points.length; i++) if (!isNonEmptyStr(r.points[i]) || r.points[i].length > 2000) return '法規卡重點第 ' + (i + 1) + ' 條為空或過長';
    return null;
  }

  function regFromRow(row) {
    return { id: Number(row.id), title: row.title, tag: row.tag, points: JSON.parse(row.points_json || '[]') };
  }

  // 依題型產生下一個題號，例如目前最大為 S580 → S581
  function nextQuestionId(questions, type) {
    var prefix = ID_PREFIX[type];
    if (!prefix) return '';
    var re = new RegExp('^' + prefix + '(\\d+)$');
    var max = 0;
    (questions || []).forEach(function (q) {
      var m = re.exec(q.id);
      if (m) max = Math.max(max, Number(m[1]));
    });
    var n = String(max + 1);
    return prefix + (n.length < 2 ? '0' + n : n);
  }

  // ---------------------------------------------------------------------------
  // 題目 <-> 資料庫列 轉換（payload 不含答案；answer 獨立存放於 answer_json）
  // ---------------------------------------------------------------------------
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function toDbRow(q) {
    var payload = {}, answer, k;
    for (k in q) if (hasOwn(q, k) && BASE_KEYS.indexOf(k) === -1) payload[k] = clone(q[k]);
    switch (q.type) {
      case 'single': case 'image': case 'multi': case 'tf':
        answer = { answer: q.answer }; delete payload.answer; break;
      case 'blank':
        answer = { acceptedAnswers: q.acceptedAnswers }; delete payload.acceptedAnswers; break;
      case 'match': case 'connect':
        answer = { answerMap: q.answerMap }; delete payload.answerMap; break;
      case 'order':
        answer = { correctOrder: q.correctOrder }; delete payload.correctOrder; break;
      case 'calc':
        answer = { fields: {} };
        payload.fields = q.fields.map(function (f) {
          answer.fields[f.key] = { expected: f.expected, tolerance: f.tolerance };
          var o = {}; for (var fk in f) if (hasOwn(f, fk) && fk !== 'expected' && fk !== 'tolerance') o[fk] = f[fk];
          return o;
        });
        break;
      case 'cloze':
        answer = { subItems: {} };
        payload.subItems = q.subItems.map(function (s) {
          answer.subItems[s.id] = s.expected;
          var o = {}; for (var sk in s) if (hasOwn(s, sk) && sk !== 'expected') o[sk] = s[sk];
          return o;
        });
        break;
      default:
        answer = null;
    }
    return {
      id: q.id,
      type: q.type,
      category: q.category,
      prompt: q.prompt,
      payload_json: JSON.stringify(payload),
      answer_json: JSON.stringify(clone(answer)),
      law_ref: q.lawRef === undefined ? null : q.lawRef,
      explanation: q.explanation === undefined ? null : q.explanation,
      difficulty: isInt(q.difficulty) ? q.difficulty : 2
    };
  }

  function fromDbRow(row) {
    var payload = JSON.parse(row.payload_json || '{}');
    var answer = JSON.parse(row.answer_json || 'null') || {};
    var q = { id: row.id, type: row.type, category: row.category, prompt: row.prompt };
    var k;
    for (k in payload) if (hasOwn(payload, k)) q[k] = payload[k];
    if (row.type === 'calc') {
      q.fields = (payload.fields || []).map(function (f) {
        var a = (answer.fields || {})[f.key] || {};
        var o = {}; for (var fk in f) if (hasOwn(f, fk)) o[fk] = f[fk];
        o.expected = a.expected; o.tolerance = a.tolerance;
        return o;
      });
    } else if (row.type === 'cloze') {
      q.subItems = (payload.subItems || []).map(function (s) {
        var o = {}; for (var sk in s) if (hasOwn(s, sk)) o[sk] = s[sk];
        o.expected = (answer.subItems || {})[s.id];
        return o;
      });
    } else {
      for (k in answer) if (hasOwn(answer, k)) q[k] = answer[k];
    }
    if (row.law_ref !== null && row.law_ref !== undefined) q.lawRef = row.law_ref;
    if (row.explanation !== null && row.explanation !== undefined) q.explanation = row.explanation;
    return q;
  }

  // ---------------------------------------------------------------------------
  // 批改：回傳 true / false；作答不完整或格式不符回傳 null
  // ---------------------------------------------------------------------------
  function normalizeBlank(s) {
    return String(s === undefined || s === null ? '' : s).trim().toLowerCase().replace(/\s+/g, '');
  }

  function isAnswerComplete(q, a) {
    var i;
    switch (q.type) {
      case 'single': case 'image':
        return isInt(a) && a >= 0 && a < q.options.length;
      case 'multi':
        if (!Array.isArray(a) || a.length === 0 || a.length > q.options.length) return false;
        for (i = 0; i < a.length; i++) if (!isInt(a[i]) || a[i] < 0 || a[i] >= q.options.length) return false;
        return true;
      case 'tf':
        return typeof a === 'boolean';
      case 'blank':
        return (isStr(a) || isNum(a)) && normalizeBlank(a) !== '' && String(a).length <= 500;
      case 'match':
        return isObj(a) && q.leftItems.every(function (it) { var v = a[String(it.id)]; return isInt(v) && v >= 0 && v < q.rightOptions.length; });
      case 'connect':
        return isObj(a) && q.leftItems.every(function (it) { return isStr(a[it.id]) && a[it.id] !== ''; });
      case 'calc':
        return isObj(a) && q.fields.every(function (f) { var v = a[f.key]; return (isNum(v) || (isStr(v) && v.trim() !== '' && v.length <= 50)) && Number.isFinite(Number(v)); });
      case 'order':
        return Array.isArray(a) && a.length === q.correctOrder.length && a.every(isStr);
      case 'cloze':
        return isObj(a) && q.subItems.every(function (s) { return isNonEmptyStr(a[s.id]); });
      default:
        return false;
    }
  }

  function grade(q, a) {
    if (!isAnswerComplete(q, a)) return null;
    switch (q.type) {
      case 'single': case 'image': case 'tf':
        return a === q.answer;
      case 'multi': {
        var x = a.slice().sort(function (m, n) { return m - n; });
        var y = q.answer.slice().sort(function (m, n) { return m - n; });
        return x.length === y.length && x.every(function (v, i) { return v === y[i]; });
      }
      case 'blank': {
        var c = normalizeBlank(a);
        return q.acceptedAnswers.some(function (ans) { return c === normalizeBlank(ans); });
      }
      case 'match':
        return q.leftItems.every(function (it) { return a[String(it.id)] === q.answerMap[String(it.id)]; });
      case 'connect':
        return q.leftItems.every(function (it) { return a[it.id] === q.answerMap[it.id]; });
      case 'calc':
        return q.fields.every(function (f) { return Math.abs(Number(a[f.key]) - f.expected) <= f.tolerance; });
      case 'order':
        return a.every(function (txt, i) { return txt === q.correctOrder[i]; });
      case 'cloze':
        return q.subItems.every(function (s) { return a[s.id] === s.expected; });
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Seed SQL 產生（瀏覽器「下載 Turso SQL」與 scripts/build.mjs 共用）
  // 換行以 char(10) 串接，使每個 INSERT 都在同一行，任何 SQL shell 皆可正確匯入。
  // ---------------------------------------------------------------------------
  function sqlStr(v) {
    if (v === null || v === undefined) return 'NULL';
    var parts = String(v).replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/'/g, "''").split('\n');
    return parts.length === 1 ? "'" + parts[0] + "'" : "('" + parts.join("'||char(10)||'") + "')";
  }

  // 新增或更新題目；更新時保留原本 rowid，題目在題庫中的順序不會改變
  var QUESTION_UPSERT_SQL = 'INSERT INTO questions (id, type, category, prompt, payload_json, answer_json, law_ref, explanation, difficulty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET type = excluded.type, category = excluded.category, prompt = excluded.prompt, payload_json = excluded.payload_json, ' +
    'answer_json = excluded.answer_json, law_ref = excluded.law_ref, explanation = excluded.explanation, difficulty = excluded.difficulty';

  function questionUpsert(q) {
    var r = toDbRow(q);
    return { sql: QUESTION_UPSERT_SQL, args: [r.id, r.type, r.category, r.prompt, r.payload_json, r.answer_json, r.law_ref, r.explanation, r.difficulty] };
  }

  function buildSeedSql(questions, regulations, opts) {
    opts = opts || {};
    var out = [];
    if (opts.includeSchema) out.push(SCHEMA_SQL, '');
    out.push('-- OSH Exam Practice Seed（由 OSHCore.buildSeedSql 產生）');
    out.push('-- Total questions: ' + questions.length + '；Regulations: ' + (regulations || []).length);
    out.push('BEGIN TRANSACTION;');
    questions.forEach(function (q) {
      var st = questionUpsert(q);
      var i = 0;
      out.push(st.sql.replace(/\?/g, function () {
        var v = st.args[i++];
        return typeof v === 'number' ? String(v) : sqlStr(v);
      }) + ';');
    });
    (regulations || []).forEach(function (l) {
      var vals = [sqlStr(l.title), sqlStr(l.tag), sqlStr(JSON.stringify(l.points))];
      if (isInt(l.id)) {
        out.push('INSERT INTO regulations (id, title, tag, points_json) VALUES (' + [String(l.id)].concat(vals).join(', ') +
          ') ON CONFLICT(id) DO UPDATE SET title = excluded.title, tag = excluded.tag, points_json = excluded.points_json, updated_at = datetime(\'now\');');
      } else {
        out.push('INSERT INTO regulations (title, tag, points_json) VALUES (' + vals.join(', ') + ');');
      }
    });
    out.push('COMMIT;');
    return out.join('\n') + '\n';
  }

  root.OSHCore = {
    TYPES: TYPES,
    ID_PREFIX: ID_PREFIX,
    SCHEMA_SQL: SCHEMA_SQL,
    escapeHtml: escapeHtml,
    isSafeImageSrc: isSafeImageSrc,
    validateQuestion: validateQuestion,
    validateRegulation: validateRegulation,
    regFromRow: regFromRow,
    nextQuestionId: nextQuestionId,
    questionUpsert: questionUpsert,
    toDbRow: toDbRow,
    fromDbRow: fromDbRow,
    isAnswerComplete: isAnswerComplete,
    grade: grade,
    buildSeedSql: buildSeedSql
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
