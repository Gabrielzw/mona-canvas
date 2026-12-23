import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          flow: ["@xyflow/react"],
          motion: ["framer-motion"],
          promptEditor: ["@codemirror/state", "@codemirror/view", "@codemirror/commands"],
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Watching a new staging folder can block its final rename on Windows.
      ignored: ["**/src-tauri/**", "**/data/**", /(?:^|[\\/])\.mona-copy-[^\\/]+(?:[\\/]|$)/],
    },
  },
});
