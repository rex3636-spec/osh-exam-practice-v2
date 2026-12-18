/** 掃描頁面與前端程式中出現的 class，產生精簡後的 public/css/app.css */
module.exports = {
  content: ["./public/index.html", "./public/js/app.js"],
  theme: { extend: {} },
  plugins: [],
};
