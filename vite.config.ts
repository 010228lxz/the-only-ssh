import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri expects a fixed port and should fail instead of silently picking another one
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: "es2021",
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes("/node_modules/@xterm/")) return "xterm";
          if (id.includes("commonjsHelpers") || /\/node_modules\/(react|react-dom|scheduler|zustand)\//.test(id)) return "react";
          if (id.includes("/node_modules/@ui-sdk/")) return "ui-sdk";
          if (id.includes("/components/liquid-glass/")) {
            if (/\/(engine|dom-snapshot|glass-layer|glass-adapt|glass-surface)\.tsx?$/.test(id)) return "liquid-glass";
            if (!id.endsWith("/runtime.ts")) return "glass-controls";
          }
        },
      },
    },
    outDir: "dist",
  },
});
