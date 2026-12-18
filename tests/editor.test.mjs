import test from "node:test";
import assert from "node:assert/strict";
import { core, editor, questions, correctAnswer } from "./helpers.mjs";

// 以「語意」比較題目（配對／計算等題型的內部 id 會重新編號，不影響內容）
function semantic(q) {
  const base = { type: q.type, id: q.id, category: q.category, prompt: q.prompt, lawRef: q.lawRef, explanation: q.explanation, source: q.source };
  switch (q.type) {
    case "single": case "multi": case "tf": case "image":
      return { ...base, options: q.options, answer: q.answer, imageSrc: q.imageSrc, imageAlt: q.imageAlt };
    case "blank": return { ...base, accepted: q.acceptedAnswers.map(String), placeholder: q.placeholder };
    case "match": return { ...base, pairs: q.leftItems.map((l) => [l.text, q.rightOptions[q.answerMap[String(l.id)]]]), rights: [...q.rightOptions].sort() };
    case "connect": {
      const t = Object.fromEntries(q.rightItems.map((r) => [r.id, r.text]));
      return { ...base, pairs: q.leftItems.map((l) => [l.text, t[q.answerMap[l.id]]]), rights: q.rightItems.map((r) => r.text).sort() };
    }
    case "calc": return { ...base, fields: q.fields.map((f) => [f.label, f.unit || undefined, f.expected, f.tolerance]) };
    case "order": return { ...base, correct: q.correctOrder, initial: q.initialOrder };
    case "cloze": {
      const lab = Object.fromEntries(q.bank.map((b) => [b.code, b.label]));
      return { ...base, bank: q.bank.map((b) => [b.code, b.label]), items: q.subItems.map((s) => [s.text, lab[s.expected]]) };
    }
  }
}

test("2,000 題經「題目 → 表單 → 題目」往返後內容不變，且可正確批改", () => {
  for (const q of questions) {
    const r = editor.fromForm(editor.toForm(q), q);
    assert.equal(r.error, undefined, `${q.id}: ${r.error}`);
    assert.deepEqual(semantic(r.question), semantic(q), q.id);
    assert.equal(core.grade(r.question, correctAnswer(r.question)), true, q.id);
  }
});

test("新增各題型（表單文字格式）", () => {
  const base = { id: "X01", category: "測試", prompt: "題目", lawRef: "", explanation: "解析", source: "114年第1梯次" };
  const ok = (f) => { const r = editor.fromForm({ ...base, ...f }); assert.equal(r.error, undefined, r.error); return r.question; };

  const s = ok({ type: "single", options: "甲\n乙\n丙\n\n丁", answer: "c" });
  assert.deepEqual(s.options, ["甲", "乙", "丙", "丁"]);
  assert.equal(s.answer, 2);
  assert.equal(s.source, "114年第1梯次");
  assert.deepEqual(ok({ type: "multi", options: "甲\n乙\n丙", answer: "C、a" }).answer, [0, 2]);
  assert.equal(ok({ type: "tf", answer: "非" }).answer, false);
  assert.deepEqual(ok({ type: "blank", accepted: "90,75\n90，75" }).acceptedAnswers, ["90,75", "90，75"]);

  const m = ok({ type: "match", pairs: "A1 => 甲\nA2 → 乙\nA3 => 甲", extraRight: "丙" });
  assert.deepEqual(m.rightOptions, ["甲", "乙", "丙"]);
  assert.deepEqual(m.answerMap, { L1: 0, L2: 1, L3: 0 });

  const c = ok({ type: "connect", pairs: "正己烷 => 活性碳管\n苯胺 => 矽膠管", extraRight: "濾紙" });
  assert.equal(c.rightItems.length, 3);
  assert.equal(core.grade(c, { A: "1", B: "2" }), true);

  const calc = ok({ type: "calc", fields: "FR | 人次/百萬工時 | 25.00 | 0.05\nSR | | 75,250 | 10" });
  assert.deepEqual(calc.fields.map((f) => [f.expected, f.tolerance, f.unit]), [[25, 0.05, "人次/百萬工時"], [75250, 10, undefined]]);

  const o = ok({ type: "order", order: "一\n二\n三" });
  assert.notDeepEqual(o.initialOrder, o.correctOrder);
  assert.deepEqual([...o.initialOrder].sort(), [...o.correctOrder].sort());

  const cl = ok({ type: "cloze", bank: "A. 爆炸性\nB. 著火性", clozeItems: "硝化甘油 => a\n黃磷 => B" });
  assert.deepEqual(cl.subItems.map((x) => x.expected), ["A", "B"]);

  const img = ok({ type: "image", options: "甲\n乙", answer: "B", imageSrc: "data:image/png;base64,AAAA", imageAlt: "圖" });
  assert.equal(img.answer, 1);
});

test("表單錯誤訊息", () => {
  const base = { id: "X01", category: "測試", prompt: "題目", explanation: "" };
  const err = (f) => editor.fromForm({ ...base, ...f }).error;
  assert.match(err({ type: "single", options: "甲", answer: "A" }), /2–6/);
  assert.match(err({ type: "single", options: "甲\n乙", answer: "C" }), /超出/);
  assert.match(err({ type: "single", options: "甲\n乙", answer: "A,B" }), /只能有一個/);
  assert.match(err({ type: "tf", answer: "也許" }), /是.*非/);
  assert.match(err({ type: "match", pairs: "甲 乙\n丙 => 丁" }), /第 1 行/);
  assert.match(err({ type: "connect", pairs: "甲 => X" }), /至少/);
  assert.match(err({ type: "calc", fields: "FR | 單位 | abc | 1" }), /正確值/);
  assert.match(err({ type: "order", order: "一\n一" }), /重複/);
  assert.match(err({ type: "cloze", bank: "A. 甲\nB. 乙", clozeItems: "x => Z" }), /不在代碼表/);
  assert.match(err({ type: "image", options: "甲\n乙", answer: "A", imageSrc: "javascript:alert(1)" }), /imageSrc/);
  assert.match(err({ type: "single", options: "甲\n乙", answer: "A", id: "bad id!" }), /id/);
  assert.match(err({ type: "single", options: "甲\n乙", answer: "A", prompt: "" }), /prompt/);
});

test("nextQuestionId 依題型產生下一個題號", () => {
  assert.equal(core.nextQuestionId(questions, "single"), "S581");
  assert.equal(core.nextQuestionId(questions, "match"), "MA131");
  assert.equal(core.nextQuestionId(questions, "cloze"), "CL121");
  assert.equal(core.nextQuestionId([], "tf"), "T01");
});
