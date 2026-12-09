/** Subscription observations and decision-only routing. No inference, credentials
 * or authority. Time values are UTC Unix seconds. Shared pools count once. */
import { recommendModelsForTask, type ComputeTaskRequirement, type ModelTaskBenchmark } from "./compute-task-fit.js";

export interface QuotaWindow {
  remaining: number;
  resetAt: number | null;
}
export interface SubscriptionPool {
  poolId: string;
  observedAt: number;
  windows: Record<"5h" | "weekly", QuotaWindow>;
  includedOnly: boolean;
  evidence: string;
}
export interface SubscriptionRoute {
  routeId: string;
  modelId: string;
  poolId: string;
  approved: boolean;
  quotaCost: Record<"5h" | "weekly", number>;
}
export interface SubscriptionRequest {
  task: ComputeTaskRequirement;
  benchmarks: ModelTaskBenchmark[];
  routes: SubscriptionRoute[];
  pools: SubscriptionPool[];
  now: number;
  minimumSamples?: number;
  excludedPools?: string[];
}
const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const fraction = (v: unknown): v is number => num(v) && v >= 0 && v <= 1;
const windows = ["5h", "weekly"] as const;

function parseReset(v: unknown): number | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(v)) return undefined;
  const t = Date.parse(v) / 1000;
  return num(t) ? t : undefined;
}

export function parseAntigravityUsage(raw: unknown, observedAt: number): SubscriptionPool[] {
  const root = obj(raw), command = obj(root?.command), data = obj(command?.data);
  if (root?.status !== "SUCCESS" || command?.name !== "usage" ||
      !num(observedAt) || !Array.isArray(data?.groups)) return [];
  const found = new Map<string, SubscriptionPool>();
  for (const value of data.groups) {
    const g = obj(value);
    const name = g?.name;
    if (name !== "Gemini Models" && name !== "Claude and GPT models") continue;
    const poolId = "agy:" + name;
    if (found.has(poolId) || !Array.isArray(g?.buckets) || g.buckets.length !== 2) return [];
    const parsed: Partial<SubscriptionPool["windows"]> = {};
    for (const entry of g.buckets) {
      const b = obj(entry), key = b?.window;
      if ((key !== "5h" && key !== "weekly") || parsed[key] || !fraction(b?.remaining_fraction)) return [];
      const resetAt = parseReset(b.reset_time);
      if (resetAt === undefined || (resetAt === null && b.remaining_fraction !== 1)) return [];
      parsed[key] = { remaining: b.remaining_fraction, resetAt };
    }
    if (!parsed["5h"] || !parsed.weekly) return [];
    // Quota metadata is not confirmation of the billing path.
    found.set(poolId, {poolId, observedAt, windows: parsed as SubscriptionPool["windows"],
      includedOnly: false, evidence: "agy usage --json"});
  }
  return [...found.values()];
}

export function parseCodexObservation(raw: unknown): SubscriptionPool | null {
  const s = obj(raw), w = obj(s?.windows);
  if (s?.provider !== "openai_codex" || s.eligible !== true ||
      s.reason !== "observed_subscription_headroom" || !num(s.observed_at)) return null;
  const parsed: Partial<SubscriptionPool["windows"]> = {};
  for (const [name, key] of [["primary","5h"],["secondary","weekly"]] as const) {
    const b = obj(w?.[name]);
    if (!num(b?.left_percent) || b.left_percent < 0 || b.left_percent > 100 ||
        !num(b.resets_at)) return null;
    parsed[key] = {remaining:b.left_percent / 100, resetAt:b.resets_at};
  }
  return {poolId:"codex", observedAt:s.observed_at, windows:parsed as SubscriptionPool["windows"],
    includedOnly:true, evidence:"sanitized Codex subscription observation"};
}

export function rankSubscriptionRoutes(input: SubscriptionRequest) {
  const abstain = (reason: string) => ({status:"abstain",reason,authority:"analysis_only",candidates:[]});
  if (!obj(input)) return abstain("invalid_input");
  const { task, benchmarks, routes, pools, now } = input;
  if (!obj(task) || !num(now) || !Array.isArray(pools) || !Array.isArray(routes) || !Array.isArray(benchmarks) ||
      !pools.every(p=>obj(p) && typeof p.poolId==="string" && p.poolId.length>0) ||
      !routes.every(r=>obj(r) && typeof r.routeId==="string" && typeof r.modelId==="string") ||
      !benchmarks.every(b=>obj(b) && typeof b.modelId==="string" && typeof b.evidenceId==="string") ||
      typeof task.taskClass !== "string" ||
      new Set(pools.map(p=>p.poolId)).size !== pools.length ||
      new Set(routes.map(r=>r.routeId)).size !== routes.length) return abstain("invalid_or_duplicate_input");
  const fit = recommendModelsForTask(task, benchmarks, input.minimumSamples ?? 30);
  if (fit.status !== "candidate") return abstain(fit.reason);
  const byPool = new Map(pools.map(p=>[p.poolId,p]));
  const excluded = new Set(input.excludedPools ?? []);
  const candidates = routes.flatMap(r => {
    const pool = byPool.get(r.poolId);
    if (!r.routeId || r.approved !== true || excluded.has(r.poolId) || !pool ||
        pool.includedOnly !== true || !pool.evidence || !num(pool.observedAt) ||
        now < pool.observedAt || now-pool.observedAt > 300) return [];
    const use = windows.map(key => {
      const w = pool.windows?.[key], cost = r.quotaCost?.[key];
      if (!w || !fraction(w.remaining) || !fraction(cost) || cost <= 0 || cost > w.remaining ||
          (w.resetAt === null ? w.remaining !== 1 : !num(w.resetAt) || w.resetAt <= now)) return Infinity;
      return cost / w.remaining;
    });
    if (!use.every(Number.isFinite)) return [];
    // Only accept an unambiguous fit record for each execution route.
    const matches = fit.candidates.filter(c=>c.modelId===r.modelId);
    if (matches.length !== 1) return [];
    const f = matches[0]!;
    return [{routeId:r.routeId,modelId:r.modelId,poolId:r.poolId,
      acceptance:f.acceptedRate,scarcityPerAcceptedTask:Math.max(...use)/f.acceptedRate,
      evidenceId:f.evidenceId,quotaEvidence:pool.evidence}];
  }).sort((a,b)=>a.scarcityPerAcceptedTask-b.scarcityPerAcceptedTask ||
    b.acceptance-a.acceptance || a.routeId.localeCompare(b.routeId));
  // Only the best route in each shared pool is a viable independent fallback.
  const seen = new Set<string>();
  const independent = candidates.filter(c=>!seen.has(c.poolId) && !!seen.add(c.poolId));
  return independent.length ? {status:"candidate",reason:"measured_fit_and_fresh_quota",
    authority:"analysis_only",candidates:independent} : abstain("no_eligible_quota_pool");
}
