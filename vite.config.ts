import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = `http://localhost:${process.env.PORT || 4000}`;

/** The API takes a few seconds to start. Waiting for it keeps the first page load free of proxy errors. */
async function waitForApi() {
  for (let i = 0; i < 40; i++) {
    if (
      await fetch(`${api}/api/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.warn(
    `The API at ${api} is not answering. Starting the web client anyway.`,
  );
}

export default defineConfig(async ({ command, isPreview }) => {
  if (command === "serve" && !isPreview) await waitForApi();
  return {
    root: "web",
    plugins: [react()],
    build: { outDir: "../dist/web", emptyOutDir: true },
    server: {
      port: 5180,
      fs: { allow: [".."] },
      proxy: { "/api": api, "/ws": { target: api, ws: true } },
    },
  };
});
