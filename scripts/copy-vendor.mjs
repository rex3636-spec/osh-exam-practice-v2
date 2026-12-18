// 將 Lucide 圖示庫複製到 public/vendor，改為自站載入（不再依賴 unpkg CDN）
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
mkdirSync(root + "public/vendor", { recursive: true });
copyFileSync(root + "node_modules/lucide/dist/umd/lucide.min.js", root + "public/vendor/lucide.min.js");
console.log("OK：public/vendor/lucide.min.js");
