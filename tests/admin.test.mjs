import test from "node:test";
import assert from "node:assert/strict";
import { questions, regulations, correctAnswer, seededDb } from "./helpers.mjs";
import { handleRequest, resetRateLimits } from "../lib/api.js";

const TOKEN = "test-admin-token-123456";
const env = { ADMIN_TOKEN: TOKEN };
const db = await seededDb();
const getDb = () => db;
const admin = (body, { token = TOKEN, ip = "9.9.9.9", e = env } = {}) =>
  handleRequest({ route: "admin", method: "POST", params: new URLSearchParams(), body, clientKey: ip, authHeader: token === null ? undefined : `Bearer ${token}`, env: e, getDb });
const getQuestions = (qs) => handleRequest({ route: "questions", method: "GET", params: new URLSearchParams(qs), getDb });
const getRegs = () => handleRequest({ route: "regulations", method: "GET", params: new URLSearchParams(), getDb });

const newQ = { id: "S581", type: "single", category: "職業安全衛生法", source: "114年第1梯次", prompt: "新題目", options: ["甲", "乙", "丙", "丁"], answer: 1, lawRef: "職安法§1", explanation: "解析" };

test("管理 API：未設定或太短的 ADMIN_TOKEN 時停用", async () => {
  resetRateLimits();
  assert.equal((await admin({ action: "verify" }, { e: {} })).status, 503);
  assert.equal((await admin({ action: "verify" }, { e: { ADMIN_TOKEN: "short" } })).status, 503);
});

test("管理 API：密碼驗證與錯誤次數限制", async () => {
  resetRateLimits();
  assert.equal((await admin({ action: "verify" })).status, 200);
  assert.equal((await admin({ action: "verify" }, { token: null })).status, 401);
  assert.equal((await admin({ action: "verify" }, { token: TOKEN + "x" })).status, 401);
  for (let i = 0; i < 9; i++) await admin({ action: "verify" }, { token: "wrong", ip: "attacker" });
  assert.equal((await admin({ action: "verify" }, { token: "wrong", ip: "attacker" })).status, 401); // 第 10 次錯誤
  // 錯滿 10 次後，即使密碼正確也會被暫時封鎖
  assert.equal((await admin({ action: "verify" }, { ip: "attacker" })).status, 429);
  assert.equal((await admin({ action: "verify" }, { ip: "other" })).status, 200);
  assert.equal((await handleRequest({ route: "admin", method: "GET", params: new URLSearchParams(), getDb, env })).status, 405);
});

test("新增歷年考題，再更新；題目順序不變", async () => {
  resetRateLimits();
  const add = await admin({ action: "saveQuestions", questions: [newQ] });
  assert.equal(add.status, 200);
  assert.deepEqual([add.body.added, add.body.updated], [1, 0]);

  const s01 = { ...questions[0], prompt: questions[0].prompt + "（修訂）" };
  const upd = await admin({ action: "saveQuestions", questions: [s01] });
  assert.deepEqual([upd.body.added, upd.body.updated], [0, 1]);

  const all = [];
  for (let off = 0; off < 2001; off += 500) all.push(...(await getQuestions(`limit=500&offset=${off}`)).body.questions);
  assert.equal(all.length, 2001);
  assert.equal(all[0].id, "S01");
  assert.match(all[0].prompt, /（修訂）$/);
  assert.deepEqual(all[2000], newQ);

  // 新題目可由伺服器批改
  const post = await handleRequest({ route: "questions", method: "POST", params: new URLSearchParams(), body: { sessionId: "admin-test-0001", questionId: "S581", userAnswer: correctAnswer(newQ) }, clientKey: "x", getDb });
  assert.equal(post.body.isCorrect, true);
});

test("批次寫入：任一題格式錯誤則全部不寫入", async () => {
  resetRateLimits();
  const bad = await admin({ action: "saveQuestions", questions: [{ ...newQ, id: "S900" }, { ...newQ, id: "S901", answer: 9 }] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.details[0], /第 2 筆/);
  const n = (await db.execute("SELECT COUNT(*) AS n FROM questions WHERE id IN ('S900','S901')")).rows[0].n;
  assert.equal(Number(n), 0);
  assert.equal((await admin({ action: "saveQuestions", questions: [newQ, newQ] })).status, 400);
  assert.equal((await admin({ action: "saveQuestions", questions: [] })).status, 400);
  assert.equal((await admin({ action: "saveQuestions", questions: Array(501).fill(newQ) })).status, 400);
  assert.equal((await admin({ action: "nope" })).status, 400);
});

test("刪除題目會一併刪除其作答紀錄", async () => {
  resetRateLimits();
  const before = (await db.execute("SELECT COUNT(*) AS n FROM quiz_attempts WHERE question_id = 'S581'")).rows[0].n;
  assert.ok(Number(before) >= 1);
  const del = await admin({ action: "deleteQuestion", id: "S581" });
  assert.equal(del.status, 200);
  assert.equal(del.body.deletedAttempts, Number(before));
  assert.equal((await admin({ action: "deleteQuestion", id: "S581" })).status, 404);
  assert.equal((await admin({ action: "deleteQuestion", id: "'; DROP TABLE x" })).status, 400);
});

test("法規速查卡：讀取、新增、更新、刪除", async () => {
  resetRateLimits();
  let r = await getRegs();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.regulations, regulations);

  const created = await admin({ action: "saveRegulation", regulation: { title: "職場霸凌防治（114年修正）", tag: "新修法規", points: ["10 人以上設申訴管道", " 30 人以上訂定規範 "] } });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal(id, regulations.length + 1);

  const updated = await admin({ action: "saveRegulation", regulation: { id, title: "職場霸凌防治", tag: "新修法規", points: ["已更新"] } });
  assert.equal(updated.status, 200);
  r = await getRegs();
  assert.deepEqual(r.body.regulations.at(-1), { id, title: "職場霸凌防治", tag: "新修法規", points: ["已更新"] });

  assert.equal((await admin({ action: "saveRegulation", regulation: { id: 999, title: "x", tag: "y", points: ["z"] } })).status, 404);
  assert.equal((await admin({ action: "saveRegulation", regulation: { title: "", tag: "y", points: ["z"] } })).status, 400);
  assert.equal((await admin({ action: "saveRegulation", regulation: { title: "x", tag: "y", points: [] } })).status, 400);

  assert.equal((await admin({ action: "deleteRegulation", id })).status, 200);
  assert.equal((await admin({ action: "deleteRegulation", id })).status, 404);
  assert.equal((await getRegs()).body.regulations.length, regulations.length);
  assert.equal((await handleRequest({ route: "regulations", method: "POST", params: new URLSearchParams(), getDb })).status, 405);
});

test("重新執行 seed 不會刪除管理者新增的法規卡", async () => {
  const created = await admin({ action: "saveRegulation", regulation: { title: "自訂", tag: "t", points: ["p"] } });
  const { readFileSync } = await import("node:fs");
  const { root } = await import("./helpers.mjs");
  await db.executeMultiple(readFileSync(root + "db/turso_seed.sql", "utf8"));
  const regs = (await getRegs()).body.regulations;
  assert.ok(regs.some((r) => r.id === created.body.id));
  assert.deepEqual(regs.slice(0, regulations.length), regulations);
});
