import "@ballast/ui/fonts.css";
import "@ballast/tokens/tokens.css";
import "@ballast/ui/app.css";
import "./web.css";
import "./glow.css";
import { createI18n, I18nContext } from "@ballast/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { watchWallets } from "./wallet.js";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root");
}
watchWallets();
// The site speaks English to everyone; the Russian texts stay in `@ballast/copy`.
const i18n = createI18n("en");
document.documentElement.lang = i18n.locale;
createRoot(root).render(
  <StrictMode>
    <I18nContext.Provider value={i18n}>
      <App />
    </I18nContext.Provider>
  </StrictMode>,
);
