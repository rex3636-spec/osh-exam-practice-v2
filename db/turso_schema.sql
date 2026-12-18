-- Turso (libSQL / SQLite) 職業安全衛生乙級管理員考題資料庫 Schema
-- 本檔由 scripts/build.mjs 自 public/js/osh-core.js 產生，請勿手動修改。
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('single','multi','tf','blank','match','connect','calc','order','image','cloze')),
  category TEXT NOT NULL,
  prompt TEXT NOT NULL,
  payload_json TEXT NOT NULL,   -- 題目顯示所需資料（選項、配對項目、圖片路徑…），不含答案
  answer_json TEXT NOT NULL,    -- 正確答案（JSON），伺服器批改用
  law_ref TEXT,
  explanation TEXT,
  difficulty INTEGER DEFAULT 2,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_questions_type ON questions(type);
CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category);

CREATE TABLE IF NOT EXISTS regulations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  tag TEXT NOT NULL,
  points_json TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  user_answer_json TEXT,
  is_correct INTEGER NOT NULL,  -- 0 或 1，由伺服器批改
  answered_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (question_id) REFERENCES questions(id)
);

CREATE INDEX IF NOT EXISTS idx_attempts_session ON quiz_attempts(session_id);
CREATE INDEX IF NOT EXISTS idx_attempts_question ON quiz_attempts(question_id);
