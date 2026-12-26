import type { LlmTarget } from "../config";

interface Request {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
  /**
   * For writing that no one is waiting on. Uses only each provider's last-listed, strongest model, so that
   * a long day of commentary can never spend the quota that chat moderation and Ask depend on.
   */
  preferQuality?: boolean;
}
interface Target extends LlmTarget {
  /** Do not call before this time. */
  restUntil: number;
  failures: number;
}

/**
 * One small client for every OpenAI-compatible provider. Targets are tried in order; one that is
 * rate limited or failing is rested, so a dead provider costs nothing. Returns null when none can
 * answer, and every caller has a non-AI path for that.
 */
export class Llm {
  private targets: Target[];
  private strongest: Target[];

  private spent = { day: "", count: 0 };

  constructor(targets: LlmTarget[], private dailyRequests = Infinity) {
    this.targets = targets.map((t) => ({ ...t, restUntil: 0, failures: 0 }));
    const providers = [...new Set(this.targets.map((t) => t.provider))];
    this.strongest = providers.map((p) => this.targets.findLast((t) => t.provider === p)!);
  }

  get status(): "off" | "ready" | "resting" {
    if (!this.targets.length) return "off";
    return this.targets.some((t) => t.restUntil <= Date.now()) ? "ready" : "resting";
  }

  /** Asks for a JSON object. The caller must still validate its shape. */
  async json(request: Request): Promise<unknown | null> {
    const deadline = Date.now() + request.timeoutMs;
    const awake = (request.preferQuality ? this.strongest : this.targets).filter((t) => t.restUntil <= Date.now());
    for (const [i, target] of awake.entries()) {
      const left = deadline - Date.now();
      if (left < 300) break;
      // One slow reply must not use up the time the next model could have answered in.
      if (!this.spend()) return null;
      const share = i < awake.length - 1 ? Math.floor(left / 2) : left;
      try {
        const text = await this.call(target, request, share);
        target.failures = 0;
        return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      } catch (err) {
        if (err instanceof SyntaxError) continue;
        target.failures += 1;
        const rest = err instanceof RateLimited ? err.restMs : err instanceof Misconfigured ? 3_600_000 : target.failures >= 3 ? 30_000 : 0;
        target.restUntil = Date.now() + rest;
        console.warn(`[llm] ${target.provider}/${target.model}: ${(err as Error).message}${rest ? `, resting ${Math.round(rest / 1000)}s` : ""}`);
      }
    }
    return null;
  }

  private spend(): boolean {
    const day = new Date().toISOString().slice(0, 10);
    if (this.spent.day !== day) this.spent = { day, count: 0 };
    return this.spent.count++ < this.dailyRequests;
  }

  private async call(target: Target, request: Request, timeoutMs: number): Promise<string> {
    const res = await fetch(`${target.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${target.apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: target.model,
        temperature: 0.6,
        max_tokens: request.maxTokens,
        response_format: { type: "json_object" },
        ...(target.model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
        messages: [{ role: "system", content: request.system }, { role: "user", content: request.user }],
      }),
    });
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after")) || 60;
      throw new RateLimited(Math.min(seconds, 3600) * 1000);
    }
    if ([401, 403, 404].includes(res.status)) throw new Misconfigured(`HTTP ${res.status}: check the API key and model name`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body: any = await res.json();
    return body.choices?.[0]?.message?.content ?? "";
  }
}

class RateLimited extends Error {
  constructor(readonly restMs: number) {
    super("rate limited");
  }
}
class Misconfigured extends Error {}
