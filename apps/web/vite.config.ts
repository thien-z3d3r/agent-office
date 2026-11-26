import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    cssCodeSplit: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("/node_modules/three/")) {
            return "three-vendor";
          }
          if (normalized.includes("/node_modules/lucide-react/")) {
            return "icons-vendor";
          }
          if (normalized.includes("/node_modules/@astryxdesign/theme-")) {
            return "astryx-theme";
          }
          if (normalized.includes("/node_modules/@astryxdesign/core/")) {
            if (
              normalized.includes("/CodeBlock") ||
              normalized.includes("/highlight") ||
              normalized.includes("/shiki")
            ) {
              return "astryx-code";
            }
            return "astryx-core";
          }
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/scheduler/") ||
            normalized.includes("/node_modules/zustand/")
          ) {
            return "react-vendor";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:4173",
      "/ws": {
        target: "ws://127.0.0.1:4173",
        ws: true,
      },
    },
  },
});
