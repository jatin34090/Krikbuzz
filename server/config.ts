import dotenv from "dotenv";
import { randomBytes } from "node:crypto";

dotenv.config({ quiet: true });

export interface LlmTarget {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  port: number;
  production: boolean;
  /** True when a reverse proxy sits in front, so its X-Forwarded-For can be believed. */
  behindProxy: boolean;
  databaseUrl: string | null;
  /** Folder for the embedded database when databaseUrl is not set. null keeps it in memory. */
  embeddedDbDir: string | null;
  redisUrl: string | null;
  jwtSecret: string;
  seedUsers: { email: string; password: string; name: string; role: "fan" | "admin" }[];
  llm: LlmTarget[];
  /** Upper limit on live commentary requests per day, so chat moderation and Ask always have quota left. */
  commentaryDailyRequests: number;
  /** Upper limit on all AI requests per day. A flood of questions or chat cannot run up a bill. */
  llmDailyRequests: number;
  /** Shortest gap between two commentary requests. Balls bowled in between share one request. */
  commentaryGapMs: number;
  ballIntervalMs: number;
  /** Games of a looping match to keep. Older balls are deleted. */
  keepGames: number;
  vapidSubject: string;
}

type Env = Record<string, string | undefined>;

function llmTargets(env: Env): LlmTarget[] {
  const providers = [
    { provider: "groq", baseUrl: "https://api.groq.com/openai/v1", key: env.GROQ_API_KEY, models: env.GROQ_MODELS || "openai/gpt-oss-20b,openai/gpt-oss-120b" },
    { provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", key: env.GEMINI_API_KEY, models: env.GEMINI_MODELS || "gemini-flash-lite-latest" },
    { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", key: env.OPENROUTER_API_KEY, models: env.OPENROUTER_MODELS || "openai/gpt-oss-20b:free" },
    { provider: "custom", baseUrl: env.LLM_BASE_URL ?? "", key: env.LLM_BASE_URL ? env.LLM_API_KEY || "none" : undefined, models: env.LLM_MODELS || "default" },
  ];
  return providers.flatMap(({ provider, baseUrl, key, models }) =>
    key ? models.split(",").map((model) => ({ provider, baseUrl, apiKey: key, model: model.trim() })) : [],
  );
}

export function loadConfig(env: Env = process.env): Config {
  const production = env.NODE_ENV === "production";
  if (production && !env.DATABASE_URL) throw new Error("DATABASE_URL is required in production");
  if (production && (env.JWT_SECRET ?? "").length < 32) throw new Error("JWT_SECRET must be at least 32 characters in production");

  const seedUsers: Config["seedUsers"] = [];
  if (env.SEED_FAN_EMAIL && env.SEED_FAN_PASSWORD) seedUsers.push({ email: env.SEED_FAN_EMAIL, password: env.SEED_FAN_PASSWORD, name: "Demo Fan", role: "fan" });
  if (env.SEED_ADMIN_EMAIL && env.SEED_ADMIN_PASSWORD) seedUsers.push({ email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD, name: "Demo Admin", role: "admin" });

  return {
    port: Number(env.PORT) || 4000,
    production,
    behindProxy: env.BEHIND_PROXY ? env.BEHIND_PROXY === "true" : production,
    databaseUrl: env.DATABASE_URL || null,
    embeddedDbDir: ".data/pg",
    redisUrl: env.REDIS_URL || null,
    // Outside production a random secret is fine: it only means a restart signs everyone out.
    jwtSecret: env.JWT_SECRET || randomBytes(32).toString("hex"),
    seedUsers,
    llm: llmTargets(env),
    commentaryDailyRequests: Number(env.COMMENTARY_DAILY_REQUESTS) || 500,
    llmDailyRequests: Number(env.LLM_DAILY_REQUESTS) || 5000,
    commentaryGapMs: 12_000,
    // The brief asks for a ball at least every 3 seconds; 2.5 leaves room for a slow database write.
    ballIntervalMs: Number(env.BALL_INTERVAL_MS) || 2500,
    keepGames: 4,
    vapidSubject: env.VAPID_SUBJECT || "https://github.com",
  };
}
