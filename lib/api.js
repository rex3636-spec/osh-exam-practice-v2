// API 的平台無關邏輯：Vercel（api/*.js）、Cloudflare Pages（functions/api/*.js）與本機開發伺服器共用。
//   /api/questions    GET 題目（分頁）、POST 作答紀錄（伺服器批改）
//   /api/regulations  GET 法規速查卡
//   /api/admin        POST 管理操作（新增／更新／刪除題目與法規），需 Authorization: Bearer <ADMIN_TOKEN>
import "../public/js/osh-core.js";

const core = globalThis.OSHCore;

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_ADMIN_BODY_BYTES = 4 * 1024 * 1024; // Vercel 單次請求上限約 4.5 MB
export const ROUTES = ["questions", "regulations", "admin"];
export function bodyLimit(route) {
  return route === "admin" ? MAX_ADMIN_BODY_BYTES : MAX_BODY_BYTES;
}
const MAX_BATCH = 500;
const MIN_TOKEN_LENGTH = 16;
const MAX_ANSWER_BYTES = 4 * 1024;
const MAX_PAGE_SIZE = 500;
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const QID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" };

function reply(status, body, extraHeaders = {}) {
  return { status, headers: { ...JSON_HEADERS, "Cache-Control": "no-store", ...extraHeaders }, body };
}

// ---------------------------------------------------------------------------
// 簡易速率限制（每個執行個體各自計算，屬於「盡力而為」；正式流量請另加 Vercel WAF / Cloudflare Rate Limiting）
// ---------------------------------------------------------------------------
function makeLimiter(windowMs, max) {
  const buckets = new Map();
  const hit = (key, now = Date.now()) => {
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets) if (now - b.start > windowMs) buckets.delete(k);
    }
    const b = buckets.get(key);
    if (!b || now - b.start > windowMs) {
      buckets.set(key, { start: now, count: 1 });
      return false;
    }
    b.count += 1;
    return b.count > max;
  };
  const blocked = (key, now = Date.now()) => {
    const b = buckets.get(key);
    return Boolean(b && now - b.start <= windowMs && b.count >= max);
  };
  return { hit, blocked, clear: () => buckets.clear() };
}

const attemptLimiter = makeLimiter(60_000, 60);        // 作答紀錄：每 IP 每分鐘 60 次
const authFailLimiter = makeLimiter(10 * 60_000, 10);  // 管理密碼錯誤：每 IP 每 10 分鐘 10 次

export function rateLimited(key, now = Date.now()) {
  return attemptLimiter.hit(key, now);
}

export function resetRateLimits() {
  attemptLimiter.clear();
  authFailLimiter.clear();
}

// ---------------------------------------------------------------------------
// GET /api/questions?type=single&limit=500&offset=0
// ---------------------------------------------------------------------------
export async function handleGet(db, params) {
  const type = params.get("type") || "all";
  if (type !== "all" && !core.TYPES.includes(type)) return reply(400, { error: "type 參數不正確" });

  const limitRaw = params.get("limit");
  const offsetRaw = params.get("offset");
  const limit = limitRaw === null ? MAX_PAGE_SIZE : Number(limitRaw);
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) return reply(400, { error: `limit 必須是 1–${MAX_PAGE_SIZE} 的整數` });
  if (!Number.isInteger(offset) || offset < 0) return reply(400, { error: "offset 必須是 0 以上的整數" });

  const where = type === "all" ? "" : " WHERE type = ?";
  const args = type === "all" ? [] : [type];
  const [countRes, rowsRes] = await Promise.all([
    db.execute({ sql: `SELECT COUNT(*) AS n FROM questions${where}`, args }),
    db.execute({
      sql: `SELECT id, type, category, prompt, payload_json, answer_json, law_ref, explanation FROM questions${where} ORDER BY rowid LIMIT ? OFFSET ?`,
      args: [...args, limit, offset],
    }),
  ]);

  const questions = [];
  for (const row of rowsRes.rows) {
    try {
      questions.push(core.fromDbRow(row));
    } catch {
      console.error(`questions.${row.id} 的 JSON 欄位損毀，已略過`);
    }
  }
  return reply(200, { questions, total: Number(countRes.rows[0].n), limit, offset }, { "Cache-Control": PUBLIC_CACHE });
}

// 管理者更新題庫後，一般使用者最多約 1 分鐘內看到新內容
const PUBLIC_CACHE = "public, max-age=30, s-maxage=60, stale-while-revalidate=300";

// ---------------------------------------------------------------------------
// GET /api/regulations
// ---------------------------------------------------------------------------
export async function handleRegulationsGet(db) {
  const res = await db.execute("SELECT id, title, tag, points_json FROM regulations ORDER BY id");
  const regulations = [];
  for (const row of res.rows) {
    try {
      regulations.push(core.regFromRow(row));
    } catch {
      console.error(`regulations.${row.id} 的 JSON 欄位損毀，已略過`);
    }
  }
  return reply(200, { regulations }, { "Cache-Control": PUBLIC_CACHE });
}

// ---------------------------------------------------------------------------
// POST /api/admin  { action, ... }   需 Authorization: Bearer <ADMIN_TOKEN>
// ---------------------------------------------------------------------------
async function sha256(text) {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// 以雜湊後逐位元比較，避免時間差洩漏密碼內容
async function tokenMatches(given, expected) {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function checkAdmin(authHeader, env, clientKey) {
  const expected = env && env.ADMIN_TOKEN;
  if (typeof expected !== "string" || expected.length < MIN_TOKEN_LENGTH) {
    return reply(503, { error: `管理功能未啟用：請在伺服器設定至少 ${MIN_TOKEN_LENGTH} 字元的 ADMIN_TOKEN 環境變數` });
  }
  const key = clientKey || "unknown";
  if (authFailLimiter.blocked(key)) return reply(429, { error: "密碼錯誤次數過多，請 10 分鐘後再試" }, { "Retry-After": "600" });
  const m = /^Bearer\s+(.+)$/i.exec(authHeader || "");
  if (!m || !(await tokenMatches(m[1].trim(), expected))) {
    authFailLimiter.hit(key);
    return reply(401, { error: "管理密碼錯誤" }, { "WWW-Authenticate": "Bearer" });
  }
  return null;
}

function validateQuestionBatch(list) {
  if (!Array.isArray(list) || list.length === 0) return `questions 必須是非空陣列`;
  if (list.length > MAX_BATCH) return `每次最多 ${MAX_BATCH} 題，請分批上傳`;
  const errors = [];
  const seen = new Set();
  list.forEach((q, i) => {
    const err = core.validateQuestion(q);
    if (err) errors.push(`第 ${i + 1} 筆：${err}`);
    else if (seen.has(q.id)) errors.push(`第 ${i + 1} 筆：題號 ${q.id} 重複`);
    else seen.add(q.id);
  });
  return errors.length ? errors : null;
}

async function existingIds(db, ids) {
  const found = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const res = await db.execute({ sql: `SELECT id FROM questions WHERE id IN (${chunk.map(() => "?").join(",")})`, args: chunk });
    res.rows.forEach((r) => found.add(r.id));
  }
  return found;
}

export async function handleAdmin(db, body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "請以 JSON 物件傳送" });
  switch (body.action) {
    case "verify":
      return reply(200, { ok: true });

    case "saveQuestions": {
      const problem = validateQuestionBatch(body.questions);
      if (problem) return reply(400, { error: Array.isArray(problem) ? "題目格式錯誤，未寫入任何資料" : problem, details: Array.isArray(problem) ? problem.slice(0, 20) : undefined });
      const ids = body.questions.map((q) => q.id);
      const before = await existingIds(db, ids);
      await db.batch(body.questions.map((q) => core.questionUpsert(q)), "write");
      const updated = ids.filter((id) => before.has(id)).length;
      return reply(200, { ok: true, added: ids.length - updated, updated });
    }

    case "deleteQuestion": {
      if (typeof body.id !== "string" || !QID_RE.test(body.id)) return reply(400, { error: "id 格式錯誤" });
      const res = await db.batch(
        [
          { sql: "DELETE FROM quiz_attempts WHERE question_id = ?", args: [body.id] },
          { sql: "DELETE FROM questions WHERE id = ?", args: [body.id] },
        ],
        "write",
      );
      if (res[1].rowsAffected === 0) return reply(404, { error: "找不到題目" });
      return reply(200, { ok: true, deletedAttempts: res[0].rowsAffected });
    }

    case "saveRegulation": {
      const r = body.regulation;
      const err = core.validateRegulation(r);
      if (err) return reply(400, { error: err });
      const points = JSON.stringify(r.points.map((p) => p.trim()));
      if (r.id) {
        const res = await db.execute({
          sql: "UPDATE regulations SET title = ?, tag = ?, points_json = ?, updated_at = datetime('now') WHERE id = ?",
          args: [r.title.trim(), r.tag.trim(), points, r.id],
        });
        if (res.rowsAffected === 0) return reply(404, { error: "找不到法規卡" });
        return reply(200, { ok: true, id: r.id, created: false });
      }
      const res = await db.execute({ sql: "INSERT INTO regulations (title, tag, points_json) VALUES (?, ?, ?)", args: [r.title.trim(), r.tag.trim(), points] });
      return reply(201, { ok: true, id: Number(res.lastInsertRowid), created: true });
    }

    case "deleteRegulation": {
      if (!Number.isInteger(body.id) || body.id < 1) return reply(400, { error: "id 格式錯誤" });
      const res = await db.execute({ sql: "DELETE FROM regulations WHERE id = ?", args: [body.id] });
      if (res.rowsAffected === 0) return reply(404, { error: "找不到法規卡" });
      return reply(200, { ok: true });
    }

    default:
      return reply(400, { error: "未知的 action" });
  }
}

// ---------------------------------------------------------------------------
// POST /api/questions  { sessionId, questionId, userAnswer }
// 由伺服器依 answer_json 批改；不信任前端傳來的 isCorrect。
// ---------------------------------------------------------------------------
export async function handlePost(db, body, clientKey) {
  if (rateLimited(clientKey || "unknown")) return reply(429, { error: "請求過於頻繁，請稍後再試" }, { "Retry-After": "60" });
  if (body === null || typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "請以 JSON 物件傳送" });

  const { sessionId, questionId, userAnswer } = body;
  if (typeof sessionId !== "string" || !SESSION_RE.test(sessionId)) return reply(400, { error: "sessionId 格式錯誤" });
  if (typeof questionId !== "string" || !QID_RE.test(questionId)) return reply(400, { error: "questionId 格式錯誤" });
  const answerJson = JSON.stringify(userAnswer ?? null);
  if (answerJson.length > MAX_ANSWER_BYTES) return reply(413, { error: "userAnswer 過大" });

  const res = await db.execute({
    sql: "SELECT id, type, category, prompt, payload_json, answer_json, law_ref, explanation FROM questions WHERE id = ?",
    args: [questionId],
  });
  if (res.rows.length === 0) return reply(404, { error: "找不到題目" });

  const question = core.fromDbRow(res.rows[0]);
  const isCorrect = core.grade(question, userAnswer);
  if (isCorrect === null) return reply(400, { error: "作答內容不完整或格式不符" });

  await db.execute({
    sql: "INSERT INTO quiz_attempts (session_id, question_id, user_answer_json, is_correct) VALUES (?, ?, ?, ?)",
    args: [sessionId, questionId, answerJson, isCorrect ? 1 : 0],
  });
  return reply(201, { ok: true, isCorrect });
}

// 共用入口：method 與已解析的 body 由各平台轉接層提供
export async function handleRequest({ route = "questions", method, params, body, clientKey, getDb, authHeader, env = {} }) {
  try {
    if (route === "questions") {
      if (method === "GET" || method === "HEAD") return await handleGet(getDb(), params);
      if (method === "POST") return await handlePost(getDb(), body, clientKey);
      return reply(405, { error: "Method not allowed" }, { Allow: "GET, HEAD, POST" });
    }
    if (route === "regulations") {
      if (method === "GET" || method === "HEAD") return await handleRegulationsGet(getDb());
      return reply(405, { error: "Method not allowed" }, { Allow: "GET, HEAD" });
    }
    if (route === "admin") {
      if (method !== "POST") return reply(405, { error: "Method not allowed" }, { Allow: "POST" });
      const denied = await checkAdmin(authHeader, env, clientKey);
      if (denied) return denied;
      return await handleAdmin(getDb(), body);
    }
    return reply(404, { error: "Not found" });
  } catch (err) {
    console.error("[api/questions]", err);
    if (err && err.code === "CONFIG") return reply(500, { error: err.message });
    return reply(500, { error: "伺服器發生錯誤，請稍後再試" });
  }
}

export function configError(message) {
  const e = new Error(message);
  e.code = "CONFIG";
  return e;
}
