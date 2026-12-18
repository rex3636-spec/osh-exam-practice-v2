// Vercel Serverless Function：/api/questions（邏輯見 lib/api.js）
import { vercelHandler } from "../lib/vercel.js";

export default vercelHandler("questions");
