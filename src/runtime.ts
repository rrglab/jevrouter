import { AnyJevProvider, BinericZuseProvider, CachedJevProvider, DemoProvider, HttpJevProvider, OpenRouterJevProvider, OpenSparkJevProvider } from "./provider.js";
import type { JevProvider } from "./types.js";

export type ProviderKind = "typesafe" | "openrouter" | "open-spark-jev" | "anyjev" | "anyjev-l0" | "zuse" | "demo";
export type KeyName = "JEV_API_KEY" | "TYPESAFE_API_KEY" | "OPENROUTER_API_KEY";
export interface ProviderOptions {
  apiKey?: string;
  endpoint?: string;
  model?: string;
  cache?: boolean;
  timeoutMs?: number;
}

/** Resolve hosted provider and key together, never borrowing another provider's credentials. */
export function providerConfiguration(kind?: string, env: NodeJS.ProcessEnv = process.env): { provider: "typesafe" | "openrouter" | "demo"; key: KeyName } {
  kind = kind?.trim() || undefined;
  if (kind !== undefined && !["typesafe", "openrouter", "demo"].includes(kind)) throw new Error("provider must be typesafe, openrouter, or demo");
  const provider = kind ?? (env.TYPESAFE_API_KEY?.trim() || env.JEV_API_KEY?.trim() ? "typesafe" : env.OPENROUTER_API_KEY?.trim() ? "openrouter" : "typesafe");
  const key: KeyName = provider === "openrouter" ? "OPENROUTER_API_KEY" : env.TYPESAFE_API_KEY?.trim() ? "TYPESAFE_API_KEY" : "JEV_API_KEY";
  return { provider: provider as "typesafe" | "openrouter" | "demo", key };
}

export function createProvider(kind?: string, options: ProviderOptions = {}): JevProvider {
  const normalizedKind = kind?.trim() || undefined;
  if ((normalizedKind === "anyjev" || normalizedKind === "anyjev-l0")) {
    // No hosted credentials or implicit cache: preserve each real decision.
    const timeout = normalizedKind === "anyjev-l0" ? process.env.ANYJEV_L0_TIMEOUT_MS : process.env.ANYJEV_TIMEOUT_MS;
    return new AnyJevProvider({
      timeoutMs: options.timeoutMs ?? (timeout === undefined ? undefined : Number(timeout)),
      mode: normalizedKind === "anyjev-l0" ? "L0" : "tacit",
      endpoint: options.endpoint ?? (normalizedKind === "anyjev-l0" ? process.env.ANYJEV_L0_API_URL ?? "http://127.0.0.1:8101/v1/decide" : process.env.ANYJEV_API_URL),
      model: options.model ?? (normalizedKind === "anyjev-l0" ? process.env.ANYJEV_L0_MODEL : process.env.ANYJEV_MODEL) ?? "",
    });
  }
  if (normalizedKind === "zuse") {
    // Never send Bineric-bound documents or credentials to the TypeSafe/OpenRouter endpoints.
    const apiKey = options.apiKey?.trim() || process.env.BINERIC_API_KEY?.trim();
    if (!apiKey) throw new Error("Missing BINERIC_API_KEY for Zuse provider");
    const provider: JevProvider = new BinericZuseProvider({
      apiKey,
      endpoint: options.endpoint ?? process.env.BINERIC_ZUSE_API_URL,
      model: options.model ?? process.env.ZUSE_MODEL ?? "zuse-27b",
    });
    return options.cache === true && process.env.JEV_ROUTER_CACHE !== "0" ? new CachedJevProvider(provider) : provider;
  }
  if (normalizedKind === "open-spark-jev") {
    const provider: JevProvider = new OpenSparkJevProvider({
      apiKey: options.apiKey?.trim() || process.env.OPEN_SPARK_JEV_API_KEY?.trim(),
      endpoint: options.endpoint ?? process.env.OPEN_SPARK_JEV_API_URL,
      model: options.model ?? process.env.OPEN_SPARK_JEV_MODEL ?? process.env.JEV_MODEL ?? "spark-s1-4b-v3",
    });
    return options.cache === true && process.env.JEV_ROUTER_CACHE !== "0" ? new CachedJevProvider(provider) : provider;
  }
  const config = providerConfiguration(normalizedKind);
  if (config.provider === "demo") return new DemoProvider();
  const apiKey = options.apiKey?.trim() || process.env[config.key]?.trim();
  if (!apiKey) throw new Error(`Missing ${config.key}. Export it in the Agent's environment; offline tests must explicitly use --provider demo.`);
  const provider: JevProvider = config.provider === "openrouter"
    ? new OpenRouterJevProvider(apiKey, options.model ?? process.env.JEV_MODEL ?? "~typesafe/jev-latest")
    : new HttpJevProvider({ apiKey, endpoint: options.endpoint ?? process.env.JEV_API_URL, model: options.model ?? process.env.JEV_MODEL ?? "jev-latest" });
  // Live by default. Enabling a cache must be intentional for routing observations.
  return options.cache === true && process.env.JEV_ROUTER_CACHE !== "0" ? new CachedJevProvider(provider) : provider;
}
