// Cloudflare Pages Function：/api/questions（邏輯見 lib/api.js）
import { cfHandler } from "../../lib/cloudflare.js";

export const onRequest = cfHandler("questions");
