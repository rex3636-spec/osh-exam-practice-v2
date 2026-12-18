import test from "node:test";
import assert from "node:assert/strict";
import { core, questions, regulations, correctAnswer, wrongAnswer, seededDb } from "./helpers.mjs";

test("題庫 2,000 題全部通過格式驗證且題號不重複", () => {
  assert.equal(questions.length, 2000);
  for (const q of questions) assert.equal(core.validateQuestion(q), null, q.id);
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
});

test("每題的正確答案判為對、錯誤答案判為錯", () => {
  for (const q of questions) {
    assert.equal(core.grade(q, correctAnswer(q)), true, `${q.id} 正解`);
    assert.equal(core.grade(q, wrongAnswer(q)), false, `${q.id} 錯解`);
  }
});

test("作答不完整時回傳 null", () => {
  const byType = Object.fromEntries(questions.map((q) => [q.type, q]));
  for (const q of Object.values(byType)) {
    assert.equal(core.grade(q, undefined), null, q.type);
    assert.equal(core.grade(q, "<img src=x onerror=alert(1)>") === true, false, q.type);
  }
  assert.equal(core.grade(byType.calc, Object.fromEntries(byType.calc.fields.map((f) => [f.key, "abc"]))), null);
});

test("toDbRow / fromDbRow 往返後內容完全相同，且 payload 不含答案", () => {
  for (const q of questions) {
    const row = core.toDbRow(q);
    const payload = JSON.parse(row.payload_json);
    for (const k of ["answer", "acceptedAnswers", "answerMap", "correctOrder"]) assert.ok(!(k in payload), `${q.id} payload 含 ${k}`);
    if (q.type === "calc") assert.ok(payload.fields.every((f) => !("expected" in f)), q.id);
    if (q.type === "cloze") assert.ok(payload.subItems.every((s) => !("expected" in s)), q.id);
    assert.deepEqual(core.fromDbRow(row), q, q.id);
  }
});

test("escapeHtml 會轉義 HTML 特殊字元", () => {
  assert.equal(core.escapeHtml(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  assert.equal(core.escapeHtml(undefined), "");
});

test("isSafeImageSrc 只允許安全的圖片來源", () => {
  for (const ok of ["images/a.jpg", "images/sub/b-1.png", "https://example.com/x.png", "data:image/png;base64,AAAA"]) assert.ok(core.isSafeImageSrc(ok), ok);
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:x", "//evil.com/a.png", "http://x/a.png", "data:text/html;base64,AAAA", "../secret", "a\" onerror=\"x", ""]) assert.ok(!core.isSafeImageSrc(bad), bad);
});

test("validateQuestion 擋下惡意或不完整的匯入資料", () => {
  const base = questions.find((q) => q.type === "single");
  assert.match(core.validateQuestion({ ...base, options: undefined }), /options/);
  assert.match(core.validateQuestion({ ...base, answer: 9 }), /answer/);
  assert.match(core.validateQuestion({ ...base, id: 'x" onmouseover="1' }), /id/);
  const img = questions.find((q) => q.type === "image");
  assert.match(core.validateQuestion({ ...img, imageSrc: "javascript:alert(1)" }), /imageSrc/);
  assert.match(core.validateQuestion(null), /物件/);
});

test("seed SQL 可完整匯入，且可重複執行（冪等）", async () => {
  const db = await seededDb();
  const n = (await db.execute("SELECT COUNT(*) AS n FROM questions WHERE answer_json IS NOT NULL")).rows[0].n;
  assert.equal(Number(n), 2000);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM regulations")).rows[0].n), regulations.length);
  const { readFileSync } = await import("node:fs");
  const { root } = await import("./helpers.mjs");
  await db.executeMultiple(readFileSync(root + "db/turso_seed.sql", "utf8"));
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM regulations")).rows[0].n), regulations.length);
  const row = (await db.execute("SELECT * FROM questions WHERE id = 'C01'")).rows[0];
  assert.deepEqual(core.fromDbRow(row), questions.find((q) => q.id === "C01"));
});

test("buildSeedSql 正確轉義單引號與換行", async () => {
  const q = { id: "T1", type: "tf", category: "測'試", prompt: "a'b\nc", answer: true, explanation: "x\r\ny'" };
  const { createClient } = await import("@libsql/client");
  const db = createClient({ url: ":memory:" });
  await db.executeMultiple(core.buildSeedSql([q], [], { includeSchema: true }));
  const row = (await db.execute("SELECT * FROM questions")).rows[0];
  assert.equal(row.prompt, "a'b\nc");
  assert.equal(row.explanation, "x\ny'");
  assert.equal(row.category, "測'試");
});
