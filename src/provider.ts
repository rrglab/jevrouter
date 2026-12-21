import type {
  CapabilityManifest,
  JevChoiceAnswer,
  JevNoulAnswer,
  JevRawResponse,
  JevRouteQuestion,
  JevScoreAnswer,
  JevProvider,
  JevRouteRequest,
} from "./types.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clamp, sha256 } from "./utils.js";

export const DEFAULT_TOOL_QUESTION = "tool";
export const DEFAULT_QUESTION_INSTRUCTIONS = "Which single capability should handle this request? Choose only from the supplied options.";

/** Build the questions payload: the caller-supplied batch, or the single default tool question.
 * Supports all three Jev primitives (Choice, Score, Noul) per the TypeSafe docs. */
function buildQuestions(request: JevRouteRequest): Record<string, Record<string, unknown>> {
  const requested: Record<string, JevRouteQuestion> = request.questions ?? { [DEFAULT_TOOL_QUESTION]: {} };
  return Object.fromEntries(
    Object.entries(requested).map(([key, question]) => {
      const type = question.type ?? "choice";
      if (type === "score") {
        if (!Array.isArray(question.criteria) || question.criteria.length === 0) {
          throw new Error(`questions.${key}: score questions require a non-empty criteria array of ordered levels`);
        }
        return [key, { type: "score", instructions: question.instructions ?? DEFAULT_QUESTION_INSTRUCTIONS, criteria: question.criteria }];
      }
      if (type === "noul") {
        const payload: Record<string, unknown> = { type: "noul", instructions: question.instructions ?? DEFAULT_QUESTION_INSTRUCTIONS };
        if (question.criteria !== undefined) payload.criteria = question.criteria;
        return [key, payload];
      }
      const criteria = question.criteria ?? Object.fromEntries(
        request.candidates.map((candidate) => [candidate.id, describeCapability(candidate)]),
      );
      if (Object.keys(criteria).length === 0) {
        throw new Error(`questions.${key}: choice questions need at least one criterion (supply candidates or an explicit criteria map)`);
      }
      return [key, { type: "choice", instructions: question.instructions ?? DEFAULT_QUESTION_INSTRUCTIONS, criteria }];
    }),
  );
}

export class JevProviderError extends Error {
  constructor(
    public readonly code: "jev_auth_error" | "jev_timeout" | "jev_malformed_response" | "jev_http_error",
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "JevProviderError";
  }
}

export interface HttpJevProviderOptions {
  apiKey: string;
  endpoint?: string;
  model?: string;
  timeoutMs?: number;
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") {
    return true;
  }
  // IPv4 loopback: 127.0.0.0/8 (127.0.0.1 - 127.255.255.255)
  if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}$/.test(host)) {
    return true;
  }
  return false;
}

export function validateEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`Invalid Jev endpoint URL: "${endpoint}". Endpoints must be valid HTTPS URLs or HTTP on loopback.`);
  }

  if (url.protocol === "https:") {
    return endpoint;
  }

  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) {
    return endpoint;
  }

  throw new Error(`Insecure Jev endpoint rejected: "${endpoint}". Configured endpoints must use HTTPS to safeguard credentials, unless connecting to loopback (localhost, 127.0.0.1, [::1]).`);
}

export class HttpJevProvider implements JevProvider {
  readonly name: string = "typesafe";
  readonly model: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: HttpJevProviderOptions) {
    this.endpoint = validateEndpoint(options.endpoint ?? "https://api.typesafe.ai/v1/systemone");
    this.model = options.model ?? "jev-latest";
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        state: request.state,
        model: request.model ?? this.model,
        questions: buildQuestions(request),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new JevProviderError("jev_timeout", `Jev request timed out after ${this.timeoutMs}ms`);
      }
      throw new JevProviderError("jev_http_error", error instanceof Error ? error.message : String(error));
    });

    if (response.status === 401 || response.status === 403) {
      throw new JevProviderError("jev_auth_error", "Jev provider rejected the API key", response.status);
    }
    if (!response.ok) {
      const body = await response.text();
      throw new JevProviderError("jev_http_error", `Jev provider returned HTTP ${response.status}: ${body.slice(0, 240)}`, response.status);
    }
    const raw = (await response.json()) as unknown;
    if (!isJevRawResponse(raw)) throw new JevProviderError("jev_malformed_response", "Jev response is not an object");
    return raw;
  }
}

/** Bineric's EU-hosted, Jev-compatible typed-decision endpoint.
 * Zuse supplies assessments only; the router retains all policy checks. */
export class BinericZuseProvider extends HttpJevProvider {
  override readonly name = "bineric-zuse";

  constructor(options: HttpJevProviderOptions) {
    super({
      ...options,
      endpoint: options.endpoint ?? "https://api.bineric.com/v1/zuse",
      model: options.model ?? "zuse-27b",
    });
  }
}

export interface OpenSparkJevProviderOptions {
  endpoint?: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
}

/** Local Open Spark Jev adapter using its Jev-compatible /v1/evaluate endpoint.
 * spark-s1 supplies probabilistic typed decisions only; router policy remains authoritative. */
export class OpenSparkJevProvider implements JevProvider {
  readonly name: string;
  readonly model: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: OpenSparkJevProviderOptions = {}) {
    this.endpoint = options.endpoint ?? "http://127.0.0.1:8400/v1/evaluate";
    this.model = options.model ?? "spark-s1-4b-v3";
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.name = `open-spark-jev:${this.model}`;
  }

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.options.apiKey?.trim()) headers.Authorization = `Bearer ${this.options.apiKey.trim()}`;
    const questions = buildQuestions(request);
    for (const [key, question] of Object.entries(questions)) {
      if (question.type === "choice" && question.criteria && typeof question.criteria === "object" && !Array.isArray(question.criteria)) {
        const count = Object.keys(question.criteria).length;
        if (count < 2) {
          throw new JevProviderError("jev_http_error", `Open Spark Jev requires at least 2 Choice options; questions.${key} has ${count}`);
        }
        if (count > 26) {
          throw new JevProviderError("jev_http_error", `Open Spark Jev supports at most 26 Choice options; questions.${key} has ${count}`);
        }
      }
      if (question.type === "score" && Array.isArray(question.criteria)) {
        if (question.criteria.length < 2) {
          throw new JevProviderError("jev_http_error", `Open Spark Jev requires at least 2 Score levels; questions.${key} has ${question.criteria.length}`);
        }
        if (question.criteria.length > 26) {
          throw new JevProviderError("jev_http_error", `Open Spark Jev supports at most 26 Score levels; questions.${key} has ${question.criteria.length}`);
        }
      }
    }

    const response = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        state: request.state,
        model: request.model ?? this.model,
        questions,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new JevProviderError("jev_timeout", `Open Spark Jev request timed out after ${this.timeoutMs}ms`);
      }
      throw new JevProviderError("jev_http_error", error instanceof Error ? error.message : String(error));
    });

    if (response.status === 401 || response.status === 403) {
      throw new JevProviderError("jev_auth_error", "Open Spark Jev rejected the API key", response.status);
    }
    if (!response.ok) {
      const body = await response.text();
      throw new JevProviderError("jev_http_error", `Open Spark Jev returned HTTP ${response.status}: ${body.slice(0, 240)}`, response.status);
    }
    const raw = (await response.json()) as unknown;
    if (!isJevRawResponse(raw) || !raw.answers || typeof raw.answers !== "object") {
      throw new JevProviderError("jev_malformed_response", "Open Spark Jev response has no answers object");
    }
    return raw;
  }
}

export interface AnyJevProviderOptions {
  mode?: "tacit" | "L0";
  endpoint?: string;
  model: string;
  timeoutMs?: number;
}

/** Nokia AnyJev Tacit HTTP adapter (v0.3.0). Explicit loopback only;
 * the upstream HTTP service has no authentication. Scores are expectations
 * over zero-based levels; confidence is readout mass, not verified accuracy. */
export class AnyJevProvider implements JevProvider {
  readonly name: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  constructor(private readonly options: AnyJevProviderOptions) {
    const url = new URL(options.endpoint ?? "http://127.0.0.1:8100/v1/decide");
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.username || url.password || url.pathname !== "/v1/decide" || url.search || url.hash) {
      throw new Error("AnyJev requires a literal loopback HTTP /v1/decide endpoint");
    }
    if (!options.model?.trim()) throw new Error("AnyJev requires an explicitly configured model");
    this.endpoint = url.href;
    this.timeoutMs = options.timeoutMs ?? (options.mode === "L0" ? 120_000 : 15_000);
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 2_147_483_647) {
      throw new Error("AnyJev timeout must be a positive supported millisecond interval");
    }
    this.name = `anyjev${options.mode === "L0" ? "-l0" : ""}:${options.model}`;
  }

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    if (request.model && request.model !== this.options.model) {
      throw new Error("AnyJev endpoint serves a fixed configured model");
    }
    const questions = Object.entries(buildQuestions(request));
    if (!questions.length) throw new Error("AnyJev needs at least one question");
    const items = questions.map(([key, q]) => {
      const kind = q.type === "noul" ? "yes_no" : q.type === "score" ? "score" : "choice";
      const options = kind === "yes_no" ? ["Yes", "No"] : kind === "score"
        ? (q.criteria as unknown[]).map((level) => typeof level === "string" ? level : JSON.stringify(level))
        : Object.keys(q.criteria as object);
      const max = kind === "score" ? 10 : 26;
      if (options.length < 2 || options.length > max || new Set(options).size !== options.length ||
          options.some(o => !o?.trim() || ["__proto__", "constructor", "prototype"].includes(o))) {
        throw new Error(`AnyJev questions.${key}: invalid or unsupported options (2–${max})`);
      }
      return {
        state: stateToText(request.state),
        question: String(q.instructions) + (kind !== "score" && q.criteria !== undefined
          ? "\nCriteria: " + JSON.stringify(q.criteria) : ""),
        kind, options, ...(kind === "score" ? { first_level: 0 } : {}),
      };
    });
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new JevProviderError(error instanceof DOMException && error.name === "TimeoutError"
        ? "jev_timeout" : "jev_http_error", "AnyJev endpoint unavailable");
    }
    if (!response.ok) throw new JevProviderError("jev_http_error", `AnyJev HTTP ${response.status}`, response.status);
    const invalid = () => new JevProviderError("jev_malformed_response", "Invalid AnyJev decision distribution or route");
    let envelope: { decisions?: unknown[] };
    try { envelope = await response.json(); } catch { throw invalid(); }
    if (!envelope || !Array.isArray(envelope.decisions) || envelope.decisions.length !== items.length) throw invalid();
    const answers = Object.fromEntries(questions.map(([key, q], i) => {
      const d = envelope.decisions![i] as Record<string, unknown> | null;
      const item = items[i];
      if (!d || typeof d !== "object" || (this.options.mode === "L0"
          ? d.route !== "decider" || d.level !== "L0"
          : !["one_forward", "cot"].includes(String(d.route))) ||
          !d.probs || typeof d.probs !== "object" || Array.isArray(d.probs)) throw invalid();
      const probabilities = d.probs as Record<string, number>;
      const values = Object.values(probabilities);
      if (values.length !== item.options.length ||
          item.options.some(o => !Object.hasOwn(probabilities, o)) ||
          values.some(p => typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) ||
          Math.abs(values.reduce((a,b) => a+b, 0)-1) > 0.001 ||
          typeof d.answer !== "string" || !item.options.includes(d.answer) ||
          d.index !== item.options.indexOf(d.answer) ||
          probabilities[d.answer] < Math.max(...values) - 1e-9) throw invalid();
      const confidence = probabilities[d.answer];
      const anyjev_route = d.route;
      const provenance = this.options.mode === "L0" ? {anyjev_route, anyjev_level:"L0"} : {anyjev_route};
      if (item.kind === "yes_no") return [key, {type:"noul", noul:probabilities.Yes, ...provenance}];
      if (item.kind === "score") return [key, {type:"score",
        score:item.options.reduce((sum,o,j)=>sum+j*probabilities[o],0),
        probabilities:Object.fromEntries(item.options.map((o,j)=>[String(j),probabilities[o]])),
        legend:Object.fromEntries((q.criteria as unknown[]).map((o,j)=>[String(j),o])),
        confidence, ...provenance}];
      return [key, {type:"choice",choice:d.answer,probabilities,confidence,...provenance}];
    }));
    return {model:this.options.model, answers, anyjev: envelope, model_identity:"operator_configured"};
  }
}

/** OpenRouter's native Decisions adapter. It uses the same typed request/response
 * shape as TypeSafe's endpoint, but through OpenRouter's alpha decisions route. */
export class OpenRouterJevProvider implements JevProvider {
  readonly name: string;
  readonly model: string;
  constructor(
    private readonly apiKey: string,
    model = "~typesafe/jev-latest",
    private readonly timeoutMs = 20_000,
  ) {
    this.model = model;
    this.name = `openrouter:${model}`;
  }

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    const response = await fetch("https://openrouter.ai/api/alpha/decisions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/jevrouter/jevrouter",
        "X-OpenRouter-Title": "JevRouter",
      },
      body: JSON.stringify({
        state: request.state,
        model: request.model ?? this.model,
        questions: buildQuestions(request),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "TimeoutError") throw new JevProviderError("jev_timeout", `OpenRouter request timed out after ${this.timeoutMs}ms`);
      throw new JevProviderError("jev_http_error", error instanceof Error ? error.message : String(error));
    });
    if (response.status === 401 || response.status === 403) throw new JevProviderError("jev_auth_error", "OpenRouter rejected the API key", response.status);
    if (!response.ok) throw new JevProviderError("jev_http_error", `OpenRouter returned HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`, response.status);
    const envelope = (await response.json()) as Record<string, unknown>;
    const answers = envelope.answers;
    if (!answers || typeof answers !== "object") throw new JevProviderError("jev_malformed_response", "OpenRouter Decisions response has no answers");
    return {
      ...envelope,
      model: typeof envelope.model === "string" ? envelope.model : this.model,
      answers: answers as Record<string, unknown>,
      usage: envelope.usage as Record<string, unknown> | undefined,
      _openrouter: { id: envelope.id, provider: "openrouter", model: envelope.model },
    };
  }
}

/** Persistent local cache keyed by the exact provider input and candidate snapshot. */
export class CachedJevProvider implements JevProvider {
  readonly name: string;
  constructor(
    private readonly inner: JevProvider,
    private readonly directory = ".jevrouter/.cache",
  ) {
    this.name = inner.name;
  }

  get model(): string | undefined {
    return this.inner.model;
  }

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    const effectiveModel = request.model ?? this.inner.model ?? null;
    const key = sha256({
      provider: this.inner.name,
      model: effectiveModel,
      state: request.state,
      candidates: request.candidates,
      questions: request.questions ?? null,
    });
    const path = join(this.directory, `${key.slice("sha256:".length)}.json`);
    try {
      return JSON.parse(await readFile(path, "utf8")) as JevRawResponse;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const response = await this.inner.decide(request);
    await mkdir(this.directory, { recursive: true });
    try {
      await writeFile(path, `${JSON.stringify(response)}\n`, { flag: "wx" });
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    return response;
  }
}

/** Offline provider for local demos. It is intentionally labelled and must not be treated as Jev. */
export class DemoProvider implements JevProvider {
  readonly name = "jevrouter-demo";
  readonly model = "jevrouter-demo";

  async decide(request: JevRouteRequest): Promise<JevRawResponse> {
    const requestTokens = tokenize(stateToText(request.state));
    const requested: Record<string, JevRouteQuestion> = request.questions ?? { [DEFAULT_TOOL_QUESTION]: {} };
    const answers = Object.fromEntries(Object.entries(requested).map(([key, question]) => {
      if ((question.type ?? "choice") === "choice") {
        const criteria = question.criteria ?? Object.fromEntries(
          request.candidates.map((candidate) => [candidate.id, describeCapability(candidate)]),
        );
        if (Object.keys(criteria).length === 0) {
          throw new Error(`questions.${key}: choice questions need at least one criterion (supply candidates or an explicit criteria map)`);
        }
        const rawScores = Object.entries(criteria).map(([id, criterion]) => ({
          id,
          score: [...requestTokens].filter((token) => tokenize(stateToText(criterion)).has(token)).length + 0.01,
        }));
        const total = rawScores.reduce((sum, item) => sum + item.score, 0);
        const probabilities = Object.fromEntries(rawScores.map(({ id, score }) => [id, score / total]));
        const choice = [...rawScores].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))[0]?.id ?? "";
        const top = choice ? probabilities[choice] : 0;
        const confidence = rawScores.length <= 1
          ? 1
          : clamp((top - 1 / rawScores.length) / Math.max(1 - 1 / rawScores.length, 0.0001));
        const choiceAnswer: JevChoiceAnswer = { type: "choice", choice, probabilities, confidence };
        return [key, choiceAnswer];
      }
      if (question.type === "score") {
        const levels = Array.isArray(question.criteria) ? question.criteria : [];
        if (levels.length === 0) {
          throw new Error(`questions.${key}: score questions require a non-empty criteria array of ordered levels`);
        }
        const levelScores = levels.map((level) => [...requestTokens].filter((token) => tokenize(stateToText(level)).has(token)).length + 0.01);
        const levelTotal = levelScores.reduce((sum, score) => sum + score, 0);
        const levelProbabilities = Object.fromEntries(levelScores.map((score, index) => [String(index), levelTotal ? score / levelTotal : 0]));
        const expected = levelScores.reduce((sum, score, index) => sum + index * (levelTotal ? score / levelTotal : 0), 0);
        return [key, { type: "score", score: expected, probabilities: levelProbabilities, confidence: 1, legend: Object.fromEntries(levels.map((level, index) => [String(index), level])) }];
      }
      if (question.type === "noul") {
        const criteria = question.criteria ?? { true: "true", false: "false" };
        const trueScore = [...requestTokens].filter((token) => tokenize(stateToText(criteria.true)).has(token)).length + 0.01;
        const falseScore = [...requestTokens].filter((token) => tokenize(stateToText(criteria.false)).has(token)).length + 0.01;
        return [key, { type: "noul", noul: clamp(trueScore / (trueScore + falseScore)) }];
      }
      throw new Error(`questions.${key}: unsupported question type`);
    }));
    return {
      model: "jevrouter-demo",
      answers,
      usage: { input_tokens: stateToText(request.state).length, output_tokens: 0 },
    };
  }
}

function stateToText(state: unknown): string {
  return typeof state === "string" ? state : JSON.stringify(state) ?? String(state);
}

export function getChoiceAnswer(raw: JevRawResponse, key: string = DEFAULT_TOOL_QUESTION): JevChoiceAnswer {
  const answer = raw.answers?.[key];
  if (!answer || typeof answer !== "object") throw new JevProviderError("jev_malformed_response", `Jev response is missing answers.${key}`);
  const value = answer as Record<string, unknown>;
  if (value.type !== "choice" || typeof value.choice !== "string" || !value.probabilities || typeof value.probabilities !== "object") {
    throw new JevProviderError("jev_malformed_response", `answers.${key} is not a Choice answer`);
  }
  const probabilities: Record<string, number> = {};
  for (const [key, probability] of Object.entries(value.probabilities as Record<string, unknown>)) {
    if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) {
      throw new JevProviderError("jev_malformed_response", `Invalid probability for ${key}`);
    }
    probabilities[key] = probability;
  }
  const confidence = typeof value.confidence === "number" ? value.confidence : Math.max(...Object.values(probabilities), 0);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new JevProviderError("jev_malformed_response", "Invalid confidence");
  }
  return { ...(value as JevChoiceAnswer), type: "choice", choice: value.choice, probabilities, confidence };
}

export function getScoreAnswer(raw: JevRawResponse, key: string): JevScoreAnswer {
  const answer = raw.answers?.[key];
  if (!answer || typeof answer !== "object") throw new JevProviderError("jev_malformed_response", `Jev response is missing answers.${key}`);
  const value = answer as Record<string, unknown>;
  if (value.type !== "score" || typeof value.score !== "number" || !Number.isFinite(value.score) || value.score < 0) {
    throw new JevProviderError("jev_malformed_response", `answers.${key} is not a Score answer`);
  }
  if (value.confidence !== undefined && (typeof value.confidence !== "number" || value.confidence < 0 || value.confidence > 1)) {
    throw new JevProviderError("jev_malformed_response", `Invalid confidence for answers.${key}`);
  }
  return { ...(value as JevScoreAnswer), type: "score", score: value.score };
}

export function getNoulAnswer(raw: JevRawResponse, key: string): JevNoulAnswer {
  const answer = raw.answers?.[key];
  if (!answer || typeof answer !== "object") throw new JevProviderError("jev_malformed_response", `Jev response is missing answers.${key}`);
  const value = answer as Record<string, unknown>;
  if (value.type !== "noul" || typeof value.noul !== "number" || !Number.isFinite(value.noul) || value.noul < 0 || value.noul > 1) {
    throw new JevProviderError("jev_malformed_response", `answers.${key} is not a Noul answer`);
  }
  return { ...(value as JevNoulAnswer), type: "noul", noul: value.noul };
}

function isJevRawResponse(value: unknown): value is JevRawResponse {
  return Boolean(value && typeof value === "object");
}

function tokenize(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []);
}

function describeCapability(candidate: CapabilityManifest): string {
  const metadata = candidate.metadata ?? {};
  const keys = ["provider", "model", "latency_class", "cost_class", "context_tokens", "max_steps", "budget_tokens", "tags"];
  const hints = keys
    .filter((key) => metadata[key] !== undefined)
    .map((key) => `${key}=${String(metadata[key])}`)
    .join(", ");
  return `${candidate.name}: ${candidate.description} [type=${candidate.type}${hints ? `; ${hints}` : ""}]`;
}
