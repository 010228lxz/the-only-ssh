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
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            // Shared transform and preload helpers must not pull the entry into vendor chunks.
            { name: "helpers", test: /@oxc-project\+runtime|vite\/preload-helper/ },
            { name: "xterm", test: /\/node_modules\/@xterm\// },
            { name: "react", test: /\/node_modules\/(react|react-dom|scheduler|zustand)\// },
            { name: "ui-sdk", test: /\/node_modules\/@ui-sdk\// },
            {
              name: "liquid-glass",
              test: /\/components\/liquid-glass\/(engine|dom-snapshot|glass-layer|glass-adapt|glass-surface)\.tsx?$/,
              priority: 1,
            },
            {
              name: "glass-controls",
              // Keep the WebGL runtime lazy-loaded by useGlassCanvas.
              test: (id) => id.includes("/components/liquid-glass/") && !id.endsWith("/runtime.ts"),
            },
          ],
        },
      },
    },
    outDir: "dist",
  },
});
