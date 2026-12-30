import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Ducky LeetCode Edition",
    description: "Your voice-powered LeetCode coding mentor.",
    permissions: ["sidePanel", "tabs"],
    host_permissions: [
      "http://localhost:3000/*",
      "http://localhost:3001/*",
      "http://127.0.0.1:3001/*",
      "https://leetcode.com/*",
    ],
    action: {},
    side_panel: {
      default_path: "sidepanel.html",
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self';",
    },
  },
});
