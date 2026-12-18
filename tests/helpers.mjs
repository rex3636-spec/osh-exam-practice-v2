import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import "../public/js/osh-core.js";

export const core = globalThis.OSHCore;
export const root = fileURLToPath(new URL("..", import.meta.url));
export const questions = JSON.parse(readFileSync(root + "db/osh_questions.json", "utf8"));
export const regulations = JSON.parse(readFileSync(root + "db/regulations.json", "utf8"));

export function correctAnswer(q) {
  switch (q.type) {
    case "single": case "image": case "tf": case "multi": return q.answer;
    case "blank": return String(q.acceptedAnswers[0]);
    case "match": case "connect": return { ...q.answerMap };
    case "calc": return Object.fromEntries(q.fields.map((f) => [f.key, String(f.expected)]));
    case "order": return [...q.correctOrder];
    case "cloze": return Object.fromEntries(q.subItems.map((s) => [s.id, s.expected]));
  }
}

export function wrongAnswer(q) {
  switch (q.type) {
    case "single": case "image": return (q.answer + 1) % q.options.length;
    case "tf": return !q.answer;
    case "multi": return q.answer.length === q.options.length ? [0] : q.options.map((_, i) => i).filter((i) => !q.answer.includes(i)).slice(0, 1).concat(q.answer);
    case "blank": return "___不可能的答案___";
    case "match": { const a = { ...q.answerMap }; const k = Object.keys(a); a[k[0]] = (a[k[0]] + 1) % q.rightOptions.length; return a; }
    case "connect": { const a = { ...q.answerMap }; const k = Object.keys(a); [a[k[0]], a[k[1]]] = [a[k[1]], a[k[0]]]; return a; }
    case "calc": return Object.fromEntries(q.fields.map((f) => [f.key, String(f.expected + f.tolerance * 10 + 1000)]));
    case "order": return [...q.correctOrder].reverse();
    case "cloze": { const a = Object.fromEntries(q.subItems.map((s) => [s.id, s.expected])); const other = q.bank.find((b) => b.code !== q.subItems[0].expected).code; a[q.subItems[0].id] = other; return a; }
  }
}

export async function seededDb() {
  const db = createClient({ url: ":memory:" });
  await db.executeMultiple(readFileSync(root + "db/turso_schema.sql", "utf8"));
  await db.executeMultiple(readFileSync(root + "db/turso_seed.sql", "utf8"));
  return db;
}

import "../public/js/osh-editor.js";
export const editor = globalThis.OSHEditor;
