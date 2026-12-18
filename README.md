# 職業安全衛生管理乙級技術士練習網站 v2.0（Turso + GitHub + Cloud）

已依您上傳的教材與考古題完整整合：
- **2,000 題精選真題**（涵蓋全部 10 大題型：單選、複選、是非、填空、配對、SVG 連連看、計算、排序、看圖回答、配合題）
- **10 大法規速查卡**（含職安法、營造標準、危險性工作場所、管理辦法、健康保護、教育訓練、危險機械、有害物質、計算公式、監測介質）
- `db/turso_schema.sql` 與完整 `db/turso_seed.sql`（含所有題目與法規卡）
- `db/osh_questions.json`（可直接匯入前端）
- `public/index.html`（單檔可獨立運作之網站）
- `api/questions.js`（Vercel / Cloud Functions 讀寫 Turso 範例）

## 快速部署三步驟
```bash
# 1. 建立 Turso 資料庫並匯入
turso db create osh-exam-db
turso db shell osh-exam-db < db/turso_schema.sql
turso db shell osh-exam-db < db/turso_seed.sql

# 2. 推送至 GitHub
git init && git add . && git commit -m "feat: OSH exam practice v2 with real bank"
git branch -M main && git remote add origin https://github.com/<帳號>/<repo>.git && git push -u origin main

# 3. 部署至 Vercel 或 Cloudflare Pages（設定環境變數 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN）
```
