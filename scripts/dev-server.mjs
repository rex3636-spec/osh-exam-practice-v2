// 本機開發伺服器：提供 public/ 靜態檔 + /api/questions（使用本機 SQLite 檔案模擬 Turso）。
// 用法：npm run dev  →  http://localhost:8787
// 若設定了 TURSO_DATABASE_URL，則改連線至該 Turso 資料庫。
// 管理密碼：環境變數 ADMIN_TOKEN；未設定時使用本機專用的預設密碼（啟動時顯示）。
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { handleRequest, bodyLimit, ROUTES } from "../lib/api.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const publicDir = join(root, "public");
const port = Number(process.env.PORT || 8787);
const env = { ADMIN_TOKEN: process.env.ADMIN_TOKEN || "local-dev-admin-token" };

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
};

// 與 vercel.json / public/_headers 相同的安全標頭
const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
const SECURITY_HEADERS = Object.fromEntries(vercel.headers[0].headers.map((x) => [x.key, x.value]));

let db;
if (process.env.TURSO_DATABASE_URL) {
  db = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
} else {
  await mkdir(join(root, ".local"), { recursive: true });
  db = createClient({ url: "file:" + join(root, ".local", "dev.db") });
  await db.executeMultiple(readFileSync(join(root, "db/turso_schema.sql"), "utf8"));
  const n = Number((await db.execute("SELECT COUNT(*) AS n FROM questions")).rows[0].n);
  if (n === 0) {
    await db.executeMultiple(readFileSync(join(root, "db/turso_seed.sql"), "utf8"));
    console.log("已匯入 seed 至 .local/dev.db");
  }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) return { error: [413, "請求內容過大"] };
    chunks.push(c);
  }
  if (!String(req.headers["content-type"] || "").includes("application/json")) return { error: [415, "Content-Type 必須是 application/json"] };
  try { return { body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }; } catch { return { error: [400, "JSON 格式錯誤"] }; }
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

  const apiMatch = /^\/api\/([a-z]+)$/.exec(url.pathname);
  if (apiMatch && ROUTES.includes(apiMatch[1])) {
    const route = apiMatch[1];
    let body;
    if (req.method === "POST") {
      const parsed = await readBody(req, bodyLimit(route));
      if (parsed.error) {
        res.writeHead(parsed.error[0], { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: parsed.error[1] }));
      }
      body = parsed.body;
    }
    const out = await handleRequest({
      route, method: req.method, params: url.searchParams, body, env,
      clientKey: req.socket.remoteAddress, authHeader: req.headers.authorization, getDb: () => db,
    });
    res.writeHead(out.status, out.headers);
    return res.end(req.method === "HEAD" ? "" : JSON.stringify(out.body));
  }

  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(publicDir, path));
  if (!file.startsWith(publicDir + sep)) { res.writeHead(403); return res.end("Forbidden"); }
  try {
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}).listen(port, () => {
  console.log(`開發伺服器：http://localhost:${port}`);
  if (!process.env.ADMIN_TOKEN) console.log(`本機管理密碼（僅供開發用）：${env.ADMIN_TOKEN}`);
});
