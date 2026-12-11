/**
 * SmartGateway execution adapter.
 *
 * Turns an ordered selection of local gateway endpoints into a real
 * OpenAI-compatible chat completion, with measured latency/tokens/cost and
 * automatic fallback to the next endpoint. It reuses `resolveSmartGatewayTarget`
 * for the primary hop, so the existing fail-closed contract (verified, allowed,
 * available, loopback-only, market-gated) governs what may run.
 */
import { resolveSmartGatewayTarget, resolveMagpieTarget, type MagpieTarget, type SmartGatewayTarget } from "./smartgateway.js";
import type { RouteResult } from "./types.js";

export type Role = "system" | "user" | "assistant";
export interface TaskMessage { role: Role; content: string; }
export interface TaskSpec { messages: TaskMessage[]; maxTokens?: number; temperature?: number; }
export interface GatewayEndpoint { name: string; baseUrl: string; model: string; transport?: "magpie"; }
export interface AttemptResult {
  name: string; ok: boolean; status: number; latencyMs: number;
  content?: string; promptTokens: number; completionTokens: number; costUsd: number | null; error?: string;
}
export interface ExecutionResult { ok: boolean; selected: string | null; fallbackUsed: boolean; attempts: AttemptResult[]; }

interface ChatResponse {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Build loopback endpoints for a running gateway from a selection order. */
export function endpointsFor(baseUrl: string, model: string): GatewayEndpoint {
  const url = new URL(baseUrl);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("gateway base must be loopback http");
  return { name: model, baseUrl: `${url.origin}/gw/${model}/v1`, model };
}

/** Resolve a free-pool route against both the local policy-approved catalog
 * and the live gateway listing. An empty, stale or malformed list fails closed.
 * Static upstreams retain their established route alias contract.
 */
export async function selectGatewayEndpoint(
  fetcher: typeof fetch, base: string, name: string, freeCatalog?: readonly string[],
): Promise<GatewayEndpoint | null> {
  const endpoint = endpointsFor(base, name);
  if (freeCatalog === undefined) return endpoint;
  if (!freeCatalog.length) return null;
  try {
    const response = await fetcher(endpoint.baseUrl + "/models", { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    const body = await response.json() as { data?: { id?: unknown }[] };
    if (!Array.isArray(body.data)) return null;
    const live = new Set(body.data.filter(x => x && typeof x.id === "string").map(x => x.id));
    const model = freeCatalog.find(id => live.has(id));
    return model ? { ...endpoint, model } : null;
  } catch { return null; }
}

/** The primary hop goes through the existing resolver: only a verified, selected model may run. */
export function resolvePrimary(result: RouteResult, targets: Record<string, SmartGatewayTarget>): SmartGatewayTarget | null {
  return resolveSmartGatewayTarget(result, targets);
}

async function runEndpoint(fetcher: typeof fetch, endpoint: GatewayEndpoint, task: TaskSpec): Promise<AttemptResult> {
  const started = Date.now();
  const base: AttemptResult = { name: endpoint.name, ok: false, status: 0, latencyMs: 0, promptTokens: 0, completionTokens: 0, costUsd: endpoint.transport === "magpie" ? null : 0 };
  try {
    const response = await fetcher(`${endpoint.baseUrl}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", authorization: endpoint.transport === "magpie" ? "Bearer magpie" : "Bearer smartgateway" },
      body: JSON.stringify({ model: endpoint.model, messages: task.messages, max_tokens: task.maxTokens ?? 256, temperature: task.temperature ?? 0, stream: false }),
      signal: AbortSignal.timeout(120_000),
      ...(endpoint.transport === "magpie" ? { redirect: "error" as const } : {}),
    });
    const latencyMs = Date.now() - started;
    const cost = Number(response.headers.get("x-smartgateway-cost-usd") ?? 0);
    const payload = await response.json().catch(() => ({})) as ChatResponse & { error?: unknown };
    const pt = Number(payload.usage?.prompt_tokens ?? 0), ct = Number(payload.usage?.completion_tokens ?? 0);
    const content = payload.choices?.[0]?.message?.content ?? undefined;
    const ok = response.ok && typeof content === "string" && content.length > 0;
    return { ...base, ok, status: response.status, latencyMs, content: content ?? undefined, promptTokens: pt, completionTokens: ct, costUsd: endpoint.transport === "magpie" ? null : Number.isFinite(cost) ? cost : 0, error: ok ? undefined : `HTTP ${response.status}` };
  } catch (e) {
    return { ...base, latencyMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Try each endpoint in order; first success wins. fallbackUsed is true if the first attempt failed. */
export async function executeWithFallback(fetcher: typeof fetch, endpoints: readonly GatewayEndpoint[], task: TaskSpec): Promise<ExecutionResult> {
  if (!endpoints.length) throw new Error("no endpoints supplied");
  if (new Set(endpoints.map(e => e.name)).size !== endpoints.length) throw new Error("duplicate endpoint name");
  const attempts: AttemptResult[] = [];
  for (let i = 0; i < endpoints.length; i++) {
    const attempt = await runEndpoint(fetcher, endpoints[i]!, task);
    attempts.push(attempt);
    if (attempt.ok) return { ok: true, selected: attempt.name, fallbackUsed: i > 0, attempts };
  }
  return { ok: false, selected: null, fallbackUsed: attempts.length > 1, attempts };
}

/** One direct request to the explicitly selected Magpie target. No second
 * gateway process and no Jev-side retries: Magpie owns its pool and failover.
 * A transport response is not proof of task acceptance or actual cost. */
export async function executeSelectedMagpie(
  fetcher: typeof fetch, result: RouteResult,
  targets: Readonly<Record<string, MagpieTarget>>, task: TaskSpec,
): Promise<{ transport: "magpie"; selected: string; model: string; upstreamSelection: "unobserved"; ok: boolean; attempt: AttemptResult }> {
  const target = resolveMagpieTarget(result, targets);
  if (!target) throw new Error("Magpie target rejected by route policy");
  if (task.maxTokens !== undefined && (!Number.isSafeInteger(task.maxTokens) || task.maxTokens < 1))
    throw new Error("invalid maxTokens");
  const selected = result.decision.selected!;
  const attempt = await runEndpoint(fetcher, { ...target, name: selected }, task);
  return { transport: "magpie", selected, model: target.model, upstreamSelection: "unobserved", ok: attempt.ok, attempt };
}
