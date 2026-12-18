// Cloudflare Pages Functions 轉接層
// 環境變數：TURSO_DATABASE_URL、TURSO_AUTH_TOKEN、ADMIN_TOKEN（建議都設為 Secret）
import { createClient } from "@libsql/client/web";
import { handleRequest, configError, bodyLimit } from "./api.js";

let client;
let clientUrl;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function cfHandler(route) {
  return async function onRequest({ request, env }) {
    const getDb = () => {
      if (!env.TURSO_DATABASE_URL) throw configError("伺服器未設定 TURSO_DATABASE_URL 環境變數");
      if (!client || clientUrl !== env.TURSO_DATABASE_URL) {
        client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
        clientUrl = env.TURSO_DATABASE_URL;
      }
      return client;
    };

    let body;
    if (request.method === "POST") {
      const limit = bodyLimit(route);
      if (Number(request.headers.get("content-length") || 0) > limit) return json(413, { error: "請求內容過大" });
      if (!(request.headers.get("content-type") || "").includes("application/json")) return json(415, { error: "Content-Type 必須是 application/json" });
      const text = await request.text();
      if (new TextEncoder().encode(text).length > limit) return json(413, { error: "請求內容過大" });
      try { body = JSON.parse(text); } catch { return json(400, { error: "JSON 格式錯誤" }); }
    }

    const out = await handleRequest({
      route,
      method: request.method,
      params: new URL(request.url).searchParams,
      body,
      clientKey: request.headers.get("cf-connecting-ip") || "unknown",
      authHeader: request.headers.get("authorization"),
      env,
      getDb,
    });
    return new Response(request.method === "HEAD" ? null : JSON.stringify(out.body), { status: out.status, headers: out.headers });
  };
}
