// 由 db/osh_questions.json 與 db/regulations.json（唯一資料來源）產生：
//   db/turso_schema.sql、db/turso_seed.sql、public/js/questions-data.js、public/js/laws-data.js
// 用法：npm run build（或 node scripts/build.mjs）
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import "../public/js/osh-core.js";

const core = globalThis.OSHCore;
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => JSON.parse(readFileSync(root + p, "utf8"));

const questions = read("db/osh_questions.json");
const regulations = read("db/regulations.json");

const errors = [];
const seen = new Set();
for (const q of questions) {
  const err = core.validateQuestion(q);
  if (err) errors.push(err);
  if (seen.has(q.id)) errors.push(`重複的題號 ${q.id}`);
  seen.add(q.id);
}
const regIds = new Set();
for (const l of regulations) {
  const err = core.validateRegulation(l);
  if (err) errors.push(`法規卡「${l.title}」：${err}`);
  if (l.id && regIds.has(l.id)) errors.push(`法規卡 id ${l.id} 重複`);
  regIds.add(l.id);
}
if (errors.length) {
  console.error(`題庫驗證失敗（${errors.length} 筆）：\n` + errors.slice(0, 30).join("\n"));
  process.exit(1);
}

const banner = "// 本檔由 scripts/build.mjs 自動產生，請勿手動修改；請改 db/*.json 後執行 npm run build。\n";
writeFileSync(root + "db/turso_schema.sql", core.SCHEMA_SQL + "\n");
writeFileSync(root + "db/turso_seed.sql", core.buildSeedSql(questions, regulations));
writeFileSync(root + "public/js/questions-data.js", banner + "window.OSH_DEFAULT_QUESTIONS = " + JSON.stringify(questions) + ";\n");
writeFileSync(root + "public/js/laws-data.js", banner + "window.OSH_LAWS_DATA = " + JSON.stringify(regulations, null, 2) + ";\n");
console.log(`OK：${questions.length} 題、${regulations.length} 張法規卡`);
