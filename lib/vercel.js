// Vercel Serverless Function 轉接層
import { createClient } from "@libsql/client/web";
import { handleRequest, configError, bodyLimit } from "./api.js";

let client;
function getDb() {
  if (!client) {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url) throw configError("伺服器未設定 TURSO_DATABASE_URL 環境變數");
    client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  }
  return client;
}

function clientKey(req) {
  const fwd = req.headers["x-forwarded-for"];
  return (typeof fwd === "string" ? fwd.split(",")[0].trim() : "") || req.socket?.remoteAddress || "unknown";
}

function parseBody(req, route) {
  if (req.method !== "POST") return { body: undefined };
  const len = Number(req.headers["content-length"] || 0);
  if (len > bodyLimit(route)) return { error: [413, "請求內容過大"] };
  if (!String(req.headers["content-type"] || "").includes("application/json")) return { error: [415, "Content-Type 必須是 application/json"] };
  let body = req.body; // Vercel 遇到無效 JSON 時，讀取 req.body 會拋出例外
  if (typeof body === "string") body = JSON.parse(body);
  return { body };
}

export function vercelHandler(route) {
  return async function handler(req, res) {
    let parsed;
    try {
      parsed = parseBody(req, route);
    } catch {
      parsed = { error: [400, "JSON 格式錯誤"] };
    }
    if (parsed.error) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(parsed.error[0]).json({ error: parsed.error[1] });
    }
    const url = new URL(req.url, "http://localhost");
    const out = await handleRequest({
      route,
      method: req.method,
      params: url.searchParams,
      body: parsed.body,
      clientKey: clientKey(req),
      authHeader: req.headers.authorization,
      env: { ADMIN_TOKEN: process.env.ADMIN_TOKEN },
      getDb,
    });
    for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
    return res.status(out.status).send(req.method === "HEAD" ? "" : JSON.stringify(out.body));
  };
}
