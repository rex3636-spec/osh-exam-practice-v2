import test from "node:test";
import assert from "node:assert/strict";
import { questions, correctAnswer, wrongAnswer, seededDb } from "./helpers.mjs";
import { handleRequest, resetRateLimits } from "../lib/api.js";

const db = await seededDb();
const getDb = () => db;
const SID = "test-session-0001";
const get = (qs = "") => handleRequest({ method: "GET", params: new URLSearchParams(qs), getDb });
const post = (body, clientKey = "1.1.1.1") => handleRequest({ method: "POST", params: new URLSearchParams(), body, clientKey, getDb });

test("GET 分頁回傳，格式與前端題庫一致", async () => {
  const first = await get("limit=500&offset=0");
  assert.equal(first.status, 200);
  assert.equal(first.body.total, 2000);
  assert.equal(first.body.questions.length, 500);
  const all = [];
  for (let off = 0; off < 2000; off += 500) all.push(...(await get(`limit=500&offset=${off}`)).body.questions);
  const byId = new Map(questions.map((q) => [q.id, q]));
  assert.equal(all.length, 2000);
  for (const q of all) assert.deepEqual(q, byId.get(q.id));
  assert.match(first.headers["Cache-Control"], /s-maxage/);
});

test("GET 依題型篩選與參數驗證", async () => {
  const r = await get("type=calc");
  assert.equal(r.status, 200);
  assert.ok(r.body.questions.every((q) => q.type === "calc"));
  assert.equal(r.body.total, questions.filter((q) => q.type === "calc").length);
  for (const qs of ["type=evil'--", "limit=0", "limit=99999", "offset=-1", "limit=abc"]) assert.equal((await get(qs)).status, 400, qs);
});

test("POST 由伺服器批改，忽略前端傳來的 isCorrect", async () => {
  resetRateLimits();
  const q = questions.find((x) => x.type === "calc");
  const wrong = await post({ sessionId: SID, questionId: q.id, userAnswer: wrongAnswer(q), isCorrect: true });
  assert.equal(wrong.status, 201);
  assert.equal(wrong.body.isCorrect, false);
  const right = await post({ sessionId: SID, questionId: q.id, userAnswer: correctAnswer(q), isCorrect: false });
  assert.equal(right.body.isCorrect, true);
  const rows = (await db.execute({ sql: "SELECT is_correct FROM quiz_attempts WHERE session_id = ? ORDER BY id", args: [SID] })).rows;
  assert.deepEqual(rows.map((r) => Number(r.is_correct)), [0, 1]);
});

test("POST 每種題型的正解都能由伺服器判為正確", async () => {
  resetRateLimits();
  const seen = new Set();
  for (const q of questions) {
    if (seen.has(q.type)) continue;
    seen.add(q.type);
    const r = await post({ sessionId: SID, questionId: q.id, userAnswer: correctAnswer(q) }, "type-" + q.type);
    assert.equal(r.status, 201, q.type);
    assert.equal(r.body.isCorrect, true, q.type);
  }
  assert.equal(seen.size, 10);
});

test("POST 輸入驗證", async () => {
  resetRateLimits();
  const q = questions[0];
  const cases = [
    [null, 400], [[1], 400], ["str", 400],
    [{ sessionId: "short", questionId: q.id, userAnswer: q.answer }, 400],
    [{ sessionId: "x".repeat(65), questionId: q.id, userAnswer: q.answer }, 400],
    [{ sessionId: SID, questionId: "'; DROP TABLE questions;--", userAnswer: 0 }, 400],
    [{ sessionId: SID, userAnswer: 0 }, 400],
    [{ sessionId: SID, questionId: "NOPE999", userAnswer: 0 }, 404],
    [{ sessionId: SID, questionId: q.id }, 400],
    [{ sessionId: SID, questionId: q.id, userAnswer: "x".repeat(5000) }, 413],
  ];
  for (const [body, status] of cases) assert.equal((await post(body, "validate")).status, status, JSON.stringify(body)?.slice(0, 60));
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM questions")).rows[0].n), 2000);
});

test("POST 超過速率上限回 429", async () => {
  resetRateLimits();
  const q = questions[0];
  let last;
  for (let i = 0; i < 61; i++) last = await post({ sessionId: SID, questionId: q.id, userAnswer: q.answer }, "flood");
  assert.equal(last.status, 429);
  assert.equal((await post({ sessionId: SID, questionId: q.id, userAnswer: q.answer }, "other-ip")).status, 201);
});

test("不支援的方法回 405；資料庫錯誤回 500 且不外洩細節", async () => {
  assert.equal((await handleRequest({ method: "DELETE", params: new URLSearchParams(), getDb })).status, 405);
  const broken = { execute: async () => { throw new Error("secret connection string"); } };
  const r = await handleRequest({ method: "GET", params: new URLSearchParams(), getDb: () => broken });
  assert.equal(r.status, 500);
  assert.doesNotMatch(JSON.stringify(r.body), /secret/);
});

test("Vercel 轉接層：未設定環境變數、錯誤 Content-Type、過大內容", async () => {
  delete process.env.TURSO_DATABASE_URL;
  const { default: handler } = await import("../api/questions.js");
  const call = (req) => new Promise((resolve) => {
    const out = { headers: {} };
    const res = {
      setHeader: (k, v) => { out.headers[k] = v; },
      status(c) { out.status = c; return this; },
      json(b) { out.body = b; resolve(out); },
      send(b) { out.body = b ? JSON.parse(b) : b; resolve(out); },
    };
    handler({ socket: {}, ...req }, res);
  });
  const noEnv = await call({ method: "GET", url: "/api/questions", headers: {} });
  assert.equal(noEnv.status, 500);
  assert.match(noEnv.body.error, /TURSO_DATABASE_URL/);
  assert.equal((await call({ method: "POST", url: "/api/questions", headers: { "content-type": "text/plain" }, body: "x" })).status, 415);
  assert.equal((await call({ method: "POST", url: "/api/questions", headers: { "content-type": "application/json", "content-length": "999999" }, body: {} })).status, 413);
  assert.equal((await call({ method: "POST", url: "/api/questions", headers: { "content-type": "application/json" }, body: "{bad" })).status, 400);
});

test("Cloudflare 轉接層：未設定環境變數、錯誤 JSON", async () => {
  const { onRequest } = await import("../functions/api/questions.js");
  const noEnv = await onRequest({ request: new Request("https://x/api/questions"), env: {} });
  assert.equal(noEnv.status, 500);
  assert.match((await noEnv.json()).error, /TURSO_DATABASE_URL/);
  const bad = await onRequest({ request: new Request("https://x/api/questions", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" }), env: {} });
  assert.equal(bad.status, 400);
  const big = await onRequest({ request: new Request("https://x/api/questions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: "x".repeat(20000) }) }), env: {} });
  assert.equal(big.status, 413);
});

test("GET 依原始題庫順序回傳（與內建題庫一致）", async () => {
  const ids = [];
  for (let off = 0; off < 2000; off += 500) ids.push(...(await get(`limit=500&offset=${off}`)).body.questions.map((q) => q.id));
  assert.deepEqual(ids, questions.map((q) => q.id));
});
