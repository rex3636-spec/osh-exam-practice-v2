/*
 * 題目編輯器：「表單文字」<-> 「題目物件」轉換（瀏覽器與 Node 測試共用）
 * 瀏覽器：window.OSHEditor；Node：import 後使用 globalThis.OSHEditor（需先載入 osh-core.js）
 *
 * 表單欄位皆為字串，多筆資料以「一行一筆」表示：
 *   options   選項（單選／複選／看圖）        answer  正確答案：A 或 A,C；是非題填「是」或「非」
 *   accepted  填空題可接受答案（一行一個）
 *   pairs     配對／連連看：「左側項目 => 右側項目」（一行一組）   extraRight  額外干擾選項（一行一個）
 *   fields    計算題：「名稱 | 單位 | 正確值 | 容許誤差」（一行一個欄位）
 *   order     排序題：正確順序（一行一個步驟）
 *   bank      配合題代碼表：「A. 標籤」或只寫「標籤」（自動編 A、B、C…）
 *   clozeItems 配合題小題：「敘述 => A」
 */
(function (root) {
  'use strict';

  var LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  var ARROW_RE = /\s*(?:=>|→|⇒)\s*/;

  function lines(s) {
    return String(s || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l !== ''; });
  }

  function splitArrow(line) {
    var m = ARROW_RE.exec(line);
    if (!m) return null;
    var left = line.slice(0, m.index).trim();
    var right = line.slice(m.index + m[0].length).trim();
    return left && right ? [left, right] : null;
  }

  function parseLetters(s, n) {
    var parts = String(s || '').toUpperCase().split(/[\s,，、;；]+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (!/^[A-Z]$/.test(parts[i])) return { error: '正確答案請填選項字母，例如 A 或 A,C' };
      var idx = LETTERS.indexOf(parts[i]);
      if (idx >= n) return { error: '正確答案 ' + parts[i] + ' 超出選項範圍（共 ' + n + ' 個選項）' };
      if (out.indexOf(idx) === -1) out.push(idx);
    }
    if (!out.length) return { error: '請填寫正確答案' };
    return { value: out.sort(function (a, b) { return a - b; }) };
  }

  function shuffledDifferent(arr) {
    if (arr.length < 2) return arr.slice();
    for (var attempt = 0; attempt < 20; attempt++) {
      var a = arr.slice();
      for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = a[i]; a[i] = a[j]; a[j] = t;
      }
      if (a.join('\u0000') !== arr.join('\u0000')) return a;
    }
    return arr.slice().reverse();
  }

  function num(s) {
    var v = Number(String(s).replace(/,/g, '').trim());
    return String(s).trim() !== '' && Number.isFinite(v) ? v : null;
  }

  // ---------------------------------------------------------------------------
  // 題目物件 -> 表單
  // ---------------------------------------------------------------------------
  function toForm(q) {
    var f = {
      type: q.type, id: q.id, category: q.category || '', source: q.source || '', prompt: q.prompt || '',
      lawRef: q.lawRef || '', explanation: q.explanation || '',
      options: '', answer: '', imageSrc: '', imageAlt: '', accepted: '', placeholder: '',
      pairs: '', extraRight: '', fields: '', order: '', bank: '', clozeItems: ''
    };
    switch (q.type) {
      case 'single': case 'image': case 'multi':
        f.options = q.options.join('\n');
        f.answer = (Array.isArray(q.answer) ? q.answer : [q.answer]).map(function (i) { return LETTERS[i]; }).join(',');
        if (q.type === 'image') { f.imageSrc = q.imageSrc || ''; f.imageAlt = q.imageAlt || ''; }
        break;
      case 'tf':
        f.answer = q.answer ? '是' : '非';
        break;
      case 'blank':
        f.accepted = q.acceptedAnswers.map(String).join('\n');
        f.placeholder = q.placeholder || '';
        break;
      case 'match': {
        var used = {};
        f.pairs = q.leftItems.map(function (li) {
          var r = q.answerMap[String(li.id)]; used[r] = true;
          return li.text + ' => ' + q.rightOptions[r];
        }).join('\n');
        f.extraRight = q.rightOptions.filter(function (_, i) { return !used[i]; }).join('\n');
        break;
      }
      case 'connect': {
        var rText = {}, usedR = {};
        q.rightItems.forEach(function (r) { rText[r.id] = r.text; });
        f.pairs = q.leftItems.map(function (li) { usedR[q.answerMap[li.id]] = true; return li.text + ' => ' + rText[q.answerMap[li.id]]; }).join('\n');
        f.extraRight = q.rightItems.filter(function (r) { return !usedR[r.id]; }).map(function (r) { return r.text; }).join('\n');
        break;
      }
      case 'calc':
        f.fields = q.fields.map(function (x) { return [x.label, x.unit || '', x.expected, x.tolerance].join(' | '); }).join('\n');
        break;
      case 'order':
        f.order = q.correctOrder.join('\n');
        break;
      case 'cloze':
        f.bank = q.bank.map(function (b) { return b.code + '. ' + b.label; }).join('\n');
        f.clozeItems = q.subItems.map(function (s) { return s.text + ' => ' + s.expected; }).join('\n');
        break;
    }
    return f;
  }

  // ---------------------------------------------------------------------------
  // 表單 -> 題目物件；回傳 { question } 或 { error }
  // previous：編輯既有題目時傳入原題，用於保留排序題的初始順序
  // ---------------------------------------------------------------------------
  function fromForm(f, previous) {
    var q = {
      id: String(f.id || '').trim(),
      type: f.type,
      category: String(f.category || '').trim(),
      prompt: String(f.prompt || '').trim()
    };
    var source = String(f.source || '').trim();
    if (source) q.source = source;
    var i, parts, ls;

    switch (f.type) {
      case 'single': case 'image': case 'multi': {
        var opts = lines(f.options);
        if (opts.length < 2 || opts.length > 6) return { error: '選項需 2–6 個（一行一個）' };
        var ans = parseLetters(f.answer, opts.length);
        if (ans.error) return ans;
        if (f.type !== 'multi' && ans.value.length !== 1) return { error: '單選題只能有一個正確答案' };
        q.options = opts;
        q.answer = f.type === 'multi' ? ans.value : ans.value[0];
        if (f.type === 'image') {
          q.imageSrc = String(f.imageSrc || '').trim();
          if (!q.imageSrc) return { error: '看圖題請上傳圖片或填寫圖片路徑' };
          var alt = String(f.imageAlt || '').trim();
          if (alt) q.imageAlt = alt;
        }
        break;
      }
      case 'tf': {
        var a = String(f.answer || '').trim().toLowerCase();
        if (['是', 'o', '○', 'true', '對', '正確'].indexOf(a) !== -1) q.answer = true;
        else if (['非', 'x', '✕', '×', 'false', '錯', '錯誤'].indexOf(a) !== -1) q.answer = false;
        else return { error: '是非題答案請選「是」或「非」' };
        break;
      }
      case 'blank': {
        var acc = lines(f.accepted);
        if (!acc.length) return { error: '請至少填寫一個可接受答案（一行一個）' };
        q.acceptedAnswers = acc;
        var ph = String(f.placeholder || '').trim();
        if (ph) q.placeholder = ph;
        break;
      }
      case 'match': case 'connect': {
        ls = lines(f.pairs);
        if (ls.length < 2) return { error: '請至少填寫 2 組配對（格式：左側項目 => 右側項目）' };
        var pairs = [];
        for (i = 0; i < ls.length; i++) {
          parts = splitArrow(ls[i]);
          if (!parts) return { error: '配對第 ' + (i + 1) + ' 行格式錯誤，請寫成「左側項目 => 右側項目」' };
          pairs.push(parts);
        }
        var rights = [];
        pairs.forEach(function (p) { if (rights.indexOf(p[1]) === -1) rights.push(p[1]); });
        lines(f.extraRight).forEach(function (r) { if (rights.indexOf(r) === -1) rights.push(r); });
        if (f.type === 'match') {
          q.leftItems = pairs.map(function (p, n) { return { id: 'L' + (n + 1), text: p[0] }; });
          q.rightOptions = rights;
          q.answerMap = {};
          pairs.forEach(function (p, n) { q.answerMap['L' + (n + 1)] = rights.indexOf(p[1]); });
        } else {
          if (pairs.length > 26) return { error: '連連看最多 26 組' };
          q.leftItems = pairs.map(function (p, n) { return { id: LETTERS[n], text: p[0] }; });
          q.rightItems = rights.map(function (r, n) { return { id: String(n + 1), text: r }; });
          q.answerMap = {};
          pairs.forEach(function (p, n) { q.answerMap[LETTERS[n]] = String(rights.indexOf(p[1]) + 1); });
        }
        break;
      }
      case 'calc': {
        ls = lines(f.fields);
        if (!ls.length) return { error: '請至少填寫一個計算欄位（格式：名稱 | 單位 | 正確值 | 容許誤差）' };
        q.fields = [];
        for (i = 0; i < ls.length; i++) {
          parts = ls[i].split('|').map(function (s) { return s.trim(); });
          if (parts.length !== 4 || !parts[0]) return { error: '計算欄位第 ' + (i + 1) + ' 行格式錯誤，請寫成「名稱 | 單位 | 正確值 | 容許誤差」' };
          var exp = num(parts[2]), tol = num(parts[3]);
          if (exp === null) return { error: '計算欄位第 ' + (i + 1) + ' 行的正確值不是數字' };
          if (tol === null || tol < 0) return { error: '計算欄位第 ' + (i + 1) + ' 行的容許誤差需為 0 以上的數字' };
          var field = { key: 'f' + (i + 1), label: parts[0], expected: exp, tolerance: tol };
          if (parts[1]) field.unit = parts[1];
          q.fields.push(field);
        }
        break;
      }
      case 'order': {
        var steps = lines(f.order);
        if (steps.length < 2) return { error: '排序題請至少填寫 2 個步驟（一行一個，依正確順序）' };
        if (new Set(steps).size !== steps.length) return { error: '排序題的步驟不可重複' };
        q.correctOrder = steps;
        var prevInit = previous && previous.type === 'order' ? previous.initialOrder : null;
        var sameItems = prevInit && prevInit.slice().sort().join('\u0000') === steps.slice().sort().join('\u0000');
        q.initialOrder = sameItems && prevInit.join('\u0000') !== steps.join('\u0000') ? prevInit.slice() : shuffledDifferent(steps);
        break;
      }
      case 'cloze': {
        var bl = lines(f.bank);
        if (bl.length < 2) return { error: '代碼表請至少填寫 2 項（一行一項）' };
        q.bank = [];
        for (i = 0; i < bl.length; i++) {
          var m = /^([A-Za-z])\s*[.．、:：)]\s*(.+)$/.exec(bl[i]);
          var code = m ? m[1].toUpperCase() : LETTERS[i];
          var label = m ? m[2].trim() : bl[i];
          if (!code) return { error: '代碼表最多 26 項' };
          if (q.bank.some(function (b) { return b.code === code; })) return { error: '代碼 ' + code + ' 重複' };
          q.bank.push({ code: code, label: label });
        }
        ls = lines(f.clozeItems);
        if (!ls.length) return { error: '請至少填寫一個小題（格式：敘述 => 代碼）' };
        q.subItems = [];
        for (i = 0; i < ls.length; i++) {
          parts = splitArrow(ls[i]);
          if (!parts) return { error: '小題第 ' + (i + 1) + ' 行格式錯誤，請寫成「敘述 => 代碼」' };
          var c = parts[1].toUpperCase();
          if (!q.bank.some(function (b) { return b.code === c; })) return { error: '小題第 ' + (i + 1) + ' 行的代碼 ' + parts[1] + ' 不在代碼表中' };
          q.subItems.push({ id: 'S' + (i + 1), text: parts[0], expected: c });
        }
        break;
      }
      default:
        return { error: '請選擇題型' };
    }

    var lawRef = String(f.lawRef || '').trim();
    var expl = String(f.explanation || '').trim();
    if (lawRef) q.lawRef = lawRef;
    q.explanation = expl;

    var err = root.OSHCore.validateQuestion(q);
    if (err) return { error: err };
    return { question: q };
  }

  root.OSHEditor = { toForm: toForm, fromForm: fromForm, lines: lines };
})(typeof globalThis !== 'undefined' ? globalThis : this);
