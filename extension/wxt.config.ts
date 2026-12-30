import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Ducky LeetCode Edition",
    description: "Your voice-powered LeetCode coding mentor.",
    permissions: ["sidePanel"],
    host_permissions: ["http://localhost:3000/*"],
    action: {},
    side_panel: {
      default_path: "sidepanel.html",
    },
  },
});
