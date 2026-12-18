import { createClient } from "@libsql/client/web";

function getDb() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

export default async function handler(req, res) {
  const db = getDb();
  if (req.method === "GET") {
    const type = req.query?.type;
    const result = type && type !== "all"
      ? await db.execute({ sql: "SELECT * FROM questions WHERE type = ? ORDER BY id", args: [type] })
      : await db.execute("SELECT * FROM questions ORDER BY id");
    const rows = result.rows.map((r) => ({
      id: r.id, type: r.type, category: r.category, prompt: r.prompt,
      ...JSON.parse(r.payload_json || "{}"),
      answer: JSON.parse(r.answer_json || "null"),
      lawRef: r.law_ref, explanation: r.explanation,
    }));
    return res.status(200).json({ questions: rows });
  }
  if (req.method === "POST") {
    const { sessionId, questionId, userAnswer, isCorrect } = req.body || {};
    await db.execute({
      sql: "INSERT INTO quiz_attempts (session_id, question_id, user_answer_json, is_correct) VALUES (?, ?, ?, ?)",
      args: [sessionId || "anon", questionId, JSON.stringify(userAnswer ?? null), isCorrect ? 1 : 0],
    });
    return res.status(201).json({ ok: true });
  }
  return res.status(405).json({ error: "Method not allowed" });
}
