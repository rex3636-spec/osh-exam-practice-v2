# 職業安全衛生管理乙級技術士練習網站 v2.2（Turso + GitHub + Cloud）

- **2,000 題精選真題**（10 大題型：單選、複選、是非、填空、配對、SVG 連連看、計算、排序、看圖回答、配合題）
- **10 張法規速查卡**
- 前端可**離線**使用（直接開啟 `public/index.html`），部署後自動改由 **Turso 資料庫**提供題庫，並由**伺服器批改**、保存作答紀錄
- **題庫管理**分頁：用表單新增歷年考題（10 種題型皆可，含「考題來源」年度／梯次欄位）、編輯或刪除題目、更新法規速查卡、批次匯入 JSON

## 題庫管理（新增歷年考題、更新法規）

開啟網站的「題庫管理」分頁：

| 儲存位置 | 條件 | 誰看得到 |
| --- | --- | --- |
| **雲端 Turso 資料庫** | 已部署且輸入正確的管理密碼（`ADMIN_TOKEN`） | 所有使用者（約 1 分鐘內生效） |
| **本機瀏覽器** | 未登入、或離線開啟 | 只有這台電腦的這個瀏覽器 |

- **新增題目**：選題型後系統自動帶入下一個題號（例如 S581、MA131），填寫題目、選項、答案、考題來源、法規依據與解析後儲存。
- **各題型的填寫格式**（表單上也有提示）：
  - 單選／複選／看圖：選項一行一個，答案填 `C` 或 `A,C`；看圖題可直接上傳圖片（700 KB 以內）
  - 配對／連連看：一行一組 `左側項目 => 右側項目`，可另加干擾選項
  - 計算題：一行一個欄位 `名稱 | 單位 | 正確值 | 容許誤差`
  - 排序題：依正確順序一行一步驟（練習時自動打亂）
  - 配合題：代碼表一行一項 `A. 標籤`，小題一行一題 `敘述 => A`
- **編輯／刪除**：搜尋題號、題目文字、類別或考題來源，點選後即可修改。「複製為新題目」可快速建立相似題。雲端刪除題目時，該題的作答紀錄也會一併刪除。
- **法規速查卡**：可新增、編輯、刪除，重點一行一條。
- **批次匯入**：上傳 JSON 題目陣列，逐題驗證後寫入目前的儲存位置（雲端每批最多 500 題，系統會自動分批）。

### 把線上修改同步回 GitHub

在網站上修改的內容存在 Turso（或瀏覽器）中，不會自動回寫到 `db/*.json`。要同步回 GitHub：

1. 在「Turso & 題庫」分頁按「下載題庫 JSON」與「下載法規 JSON」。
2. 用下載的檔案取代 `db/osh_questions.json` 與 `db/regulations.json`。
3. 執行 `npm run build`，再提交到 GitHub。

> 重新執行 `turso_seed.sql` 時，seed 裡有的題目與法規卡會被還原成 seed 的版本；在線上**新增**的題目與法規卡則會保留。若已在線上修改既有題目，請先依上述步驟同步回 `db/*.json` 再重新 seed。

## 專案結構

```
db/osh_questions.json      題庫（唯一資料來源，修改題目請改這裡）
db/regulations.json        法規速查卡（唯一資料來源，含固定 id）
db/turso_schema.sql        ← 自動產生
db/turso_seed.sql          ← 自動產生（含全部題目、答案與法規卡，可重複執行）
public/                    網站靜態檔（部署輸出目錄）
  index.html               版面
  js/app.js                前端主程式
  js/osh-core.js           前後端共用：HTML 轉義、題目驗證、批改、資料庫格式轉換、SQL 產生
  js/osh-editor.js         題庫管理表單 <-> 題目格式轉換
  js/questions-data.js     ← 自動產生（離線用內建題庫）
  js/laws-data.js          ← 自動產生
  css/app.css              ← 自動產生（Tailwind 編譯結果）
  vendor/lucide.min.js     ← 自動產生（圖示庫，自站載入）
  images/                  看圖題圖片
  _headers                 Cloudflare Pages 安全標頭（CSP 等）
lib/api.js                 API 共用邏輯（驗證、批改、速率限制、分頁、管理操作）
lib/vercel.js、lib/cloudflare.js  平台轉接層
api/*.js                   Vercel 入口（questions、regulations、admin）
functions/api/*.js         Cloudflare Pages 入口
scripts/                   建置腳本與本機開發伺服器
tests/                     自動化測試
```

修改 `db/*.json`、`public/js/app.js` 或 `public/index.html` 後，執行 `npm run build` 重新產生上面標示「自動產生」的檔案，並一起提交到 GitHub。

## 本機開發

```bash
npm install
```

```bash
npm run build
```

```bash
npm test
```

```bash
npm run dev
```

`npm run dev` 會在 http://localhost:8787 啟動網站與 API，並使用本機 SQLite 檔（`.local/dev.db`，首次啟動自動匯入 seed）模擬 Turso。若設定了 `TURSO_DATABASE_URL`／`TURSO_AUTH_TOKEN` 環境變數，則改連線到該 Turso 資料庫。本機的管理密碼預設為 `local-dev-admin-token`（啟動時會顯示；可用 `ADMIN_TOKEN` 環境變數覆寫）。

## 部署

### 1. 建立 Turso 資料庫並匯入

```bash
turso db create osh-exam-db
```

```bash
turso db shell osh-exam-db < db/turso_schema.sql
```

```bash
turso db shell osh-exam-db < db/turso_seed.sql
```

```bash
turso db tokens create osh-exam-db
```

### 2. 推送至 GitHub

```bash
git init && git add . && git commit -m "feat: OSH exam practice v2.1"
```

```bash
git branch -M main && git remote add origin https://github.com/<帳號>/<repo>.git && git push -u origin main
```

### 3a. Vercel

匯入 GitHub repo 即可（`vercel.json` 已設定輸出目錄 `public` 與安全標頭）。在 Project Settings → Environment Variables 設定：

- `TURSO_DATABASE_URL`（例如 `libsql://osh-exam-db-<org>.turso.io`）
- `TURSO_AUTH_TOKEN`
- `ADMIN_TOKEN`：題庫管理密碼，至少 16 字元（可用 `openssl rand -base64 24` 產生）。未設定則雲端管理功能停用，網站仍可正常練習。

### 3b. Cloudflare Pages

連接 GitHub repo，Build command 填 `npm ci`，Build output directory 填 `public`。API 位於 `functions/api/questions.js`，會自動部署為 `/api/questions`。在 Settings → Variables and Secrets 設定 `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` 與 `ADMIN_TOKEN`（建議都設為 Secret）。

## API

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| GET | `/api/questions?type=calc&limit=500&offset=0` | 分頁取得題目（`limit` 上限 500；`type` 可省略或為 `all`）。回應含 `total`，並設有 CDN 快取。 |
| POST | `/api/questions` | Body：`{ "sessionId": "...", "questionId": "S01", "userAnswer": 2 }`。伺服器依資料庫答案批改後寫入 `quiz_attempts`，回傳 `{ ok, isCorrect }`。 |
| GET | `/api/regulations` | 取得法規速查卡。 |
| POST | `/api/admin` | 需 `Authorization: Bearer <ADMIN_TOKEN>`。Body 的 `action` 可為 `verify`、`saveQuestions`（`questions` 陣列，新增或更新，最多 500 題，任一題錯誤則整批不寫入）、`deleteQuestion`（`id`）、`saveRegulation`（`regulation`，有 `id` 為更新、無則新增）、`deleteRegulation`（`id`）。 |

安全設計：
- 不接受前端傳來的 `isCorrect`，一律由伺服器批改。
- 檢查 `sessionId`／`questionId` 格式與作答大小（4 KB 上限），請求內容上限 16 KB。
- 每個 IP 每分鐘最多 60 次 POST。這是各執行個體各自計算的簡易限制；流量大時建議再加上 Vercel Firewall 或 Cloudflare Rate Limiting 規則。
- 錯誤一律回傳通用訊息，不外洩資料庫細節。
- 管理密碼以雜湊後定時比較驗證；同一 IP 10 分鐘內錯誤 10 次即暫時封鎖。密碼只存在瀏覽器分頁的 sessionStorage，關閉分頁即登出。

> 註：GET 會回傳正確答案，讓前端能即時顯示對錯與解析；這是練習網站的設計取捨。若要做正式測驗，請把 GET 改為不含答案，前端改用 POST 的回應顯示結果。

## 題庫匯入格式

「Turso & 題庫」分頁可匯入 JSON 陣列，每題格式與 `db/osh_questions.json` 相同。系統會逐題驗證：題號相同者覆蓋更新，格式錯誤者略過並顯示原因。看圖題的 `imageSrc` 只接受站內相對路徑、`https://` 或圖片 base64 data URI。
