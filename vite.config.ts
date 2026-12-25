import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = `http://localhost:${process.env.PORT || 4000}`;

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: { port: 5180, fs: { allow: [".."] }, proxy: { "/api": api, "/ws": { target: api, ws: true } } },
});
