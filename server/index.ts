import { startApp } from "./app";
import { loadConfig } from "./config";

// A last resort: one failed background task should be logged, not end the match for everyone.
process.on("unhandledRejection", (err) => console.error("[unhandled]", err));

const config = loadConfig();
const app = await startApp(config);
console.log(
  `Krikbuzz Live on http://localhost:${app.port} | db: ${config.databaseUrl ? "postgres" : "embedded"} | redis: ${config.redisUrl ? "on" : "off"} | ai: ${config.llm.map((t) => `${t.provider}/${t.model}`).join(", ") || "off (no API key)"}`,
);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    // Do not hang a deploy on a slow connection.
    setTimeout(() => process.exit(1), 8_000).unref();
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
