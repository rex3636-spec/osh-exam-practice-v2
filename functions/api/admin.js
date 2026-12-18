// Cloudflare Pages Function：/api/admin（邏輯見 lib/api.js）
import { cfHandler } from "../../lib/cloudflare.js";

export const onRequest = cfHandler("admin");
