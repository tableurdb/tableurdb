import { defineConfig } from "astro/config";
import { address } from "./address.mjs";

export default defineConfig({
  site: address,
  // A line break before a link is a space, as in HTML.
  compressHTML: true,
  trailingSlash: "always",
  // Nothing is written in the page itself: its policy allows files alone.
  build: { inlineStylesheets: "never" },
  vite: { build: { assetsInlineLimit: 0 } },
  markdown: { syntaxHighlight: false },
  devToolbar: { enabled: false },
});
