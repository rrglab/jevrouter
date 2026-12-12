/**
 * SmartGateway — a loopback OpenAI-compatible multiplexer.
 *
 * Own the infrastructure: the route decision names a local endpoint
 * `/gw/<name>/v1`; this server holds the upstream mapping, the model id and
 * any credential ENV VAR NAME (never a secret value) server-side. Clients
 * (Hermes, DSH, CAI, Synapse, any OpenAI client) point at
 * http://127.0.0.1:<port>/gw/<name>/v1 and carry a placeholder bearer.
 *
 * Every call appends one JSONL ledger entry with latency, tokens, cost and
 * outcome so realized value is recorded, not assumed. Read-only discovery
 * never runs here; this module only forwards inference.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { appendFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { RouteResult, RouterCandidate } from "./types.js";
import { freeMarketModels } from "./model-market.js";

export type GatewayRoute = "FREE" | "INCLUDED" | "ECONOMY" | "PERFORMANCE";

export interface GatewayUpstream {
  /** Upstream OpenAI-compatible base, e.g. http://127.0.0.1:8645/v1 */
  baseUrl: string;
  /** Upstream model id sent to the provider (kept server-side, not in the decision). */
  model: string;
  route: GatewayRoute;
  /** Declared cost ceiling per call in USD. FREE/INCLUDED must be 0. */
  maxCostUsd: number;
  /** Optional credential ENV VAR NAME (never the value). */
  apiKeyEnv?: string;
  /** Optional [input, output] USD per million tokens for honest cost accounting. */
  pricingUsdPerMillion?: [number, number];
  /** Declared quality in [0,1] for selection. */
  quality?: number;
  /** Dynamic, exact free variants from the existing Speider catalog. */
  freeMarket?: { provider: "nous" | "openrouter"; evidencePath: string };
}

export interface GatewayConfig {
  schema: "smartgateway.config.v1";
  upstreams: Record<string, GatewayUpstream>;
}

export interface LedgerEntry {
  ts: string;
  name: string;
  model: string;
  route: GatewayRoute;
  ok: boolean;
  status: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  requestDigest: string;
  error?: string;
  retryAfterSeconds?: number;
  quotaBlocked?: boolean;
  streamMode?: "native" | "buffered";
  usageReported?: boolean;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const MAX_BODY = 2_000_000;

/** Validate a config fail-closed. Unknown fields, remote plaintext, missing model → throw. */
export function parseGatewayConfig(input: unknown): GatewayConfig {
  if (!input || typeof input !== "object") throw new Error("gateway config must be an object");
  const cfg = input as Partial<GatewayConfig>;
  if (cfg.schema !== "smartgateway.config.v1") throw new Error("gateway config schema must be smartgateway.config.v1");
  if (!cfg.upstreams || typeof cfg.upstreams !== "object") throw new Error("gateway config needs an upstreams map");
  const out: Record<string, GatewayUpstream> = {};
  for (const [name, raw] of Object.entries(cfg.upstreams)) {
    if (!NAME.test(name)) throw new Error(`invalid upstream name: ${name}`);
    if (!raw || typeof raw !== "object") throw new Error(`upstream ${name} must be an object`);
    const u = raw as GatewayUpstream;
    if (typeof u.model !== "string" || !u.model.trim()) throw new Error(`upstream ${name} needs a model`);
    if (!["FREE", "INCLUDED", "ECONOMY", "PERFORMANCE"].includes(u.route)) throw new Error(`upstream ${name} has invalid route`);
    if (!Number.isFinite(u.maxCostUsd) || u.maxCostUsd < 0) throw new Error(`upstream ${name} needs a finite maxCostUsd >= 0`);
    if ((u.route === "FREE" || u.route === "INCLUDED") && u.maxCostUsd !== 0) throw new Error(`upstream ${name} route ${u.route} must declare maxCostUsd 0`);
    if (u.apiKeyEnv !== undefined && (typeof u.apiKeyEnv !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(u.apiKeyEnv))) throw new Error(`upstream ${name} apiKeyEnv must be an ENV VAR name`);
    if (u.pricingUsdPerMillion !== undefined && (!Array.isArray(u.pricingUsdPerMillion) || u.pricingUsdPerMillion.length !== 2 || u.pricingUsdPerMillion.some(p => !Number.isFinite(p) || p < 0))) throw new Error(`upstream ${name} pricingUsdPerMillion must be [in, out]`);
    if (u.quality !== undefined && (!Number.isFinite(u.quality) || u.quality < 0 || u.quality > 1)) throw new Error(`upstream ${name} quality must be in [0,1]`);
    if (u.freeMarket !== undefined) {
      const g = u.freeMarket;
      if (!g || !["nous", "openrouter"].includes(g.provider) ||
          typeof g.evidencePath !== "string" || !g.evidencePath.startsWith("/") ||
          u.route !== "FREE" || u.maxCostUsd !== 0 || u.model !== "free-market" ||
          u.pricingUsdPerMillion?.some(p => p !== 0)) throw new Error("invalid free market pool");
    }
    const url = upstreamUrl(u.baseUrl, name);
    if (u.freeMarket && u.freeMarket.provider === "nous" &&
        !/^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/.test(url)) throw new Error("Nous free pool requires existing loopback proxy");
    if (u.freeMarket && u.freeMarket.provider === "openrouter" &&
        (url.replace(/\/$/, "") !== "https://openrouter.ai/api/v1" || !u.apiKeyEnv))
      throw new Error("OpenRouter free pool requires official endpoint and configured credential");
    out[name] = { ...u, baseUrl: url.replace(/\/$/, "") };
  }
  if (!Object.keys(out).length) throw new Error("gateway config needs at least one upstream");
  return { schema: "smartgateway.config.v1", upstreams: out };
}

function upstreamUrl(base: string, name: string): string {
  let url: URL;
  try { url = new URL(base); } catch { throw new Error(`upstream ${name} baseUrl is not a URL`); }
  const loop = LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loop)) throw new Error(`upstream ${name} must be https or loopback http`);
  if (url.username || url.password) throw new Error(`upstream ${name} baseUrl must not embed credentials`);
  if (url.search || url.hash) throw new Error(`upstream ${name} baseUrl must not carry a query or fragment`);
  return url.href;
}

/** Holds the upstream map and the ledger sink. The server never authorizes a route. */
export class SmartGateway {
  readonly config: GatewayConfig;
  private readonly ledgerPath?: string;
  private readonly entries: LedgerEntry[] = [];
  // An upstream identity shares one credential and quota, even when it serves multiple models.
  private readonly quota = new Map<string, { until: number; strikes: number; probing: boolean }>();

  constructor(config: GatewayConfig, ledgerPath?: string) {
    this.config = parseGatewayConfig(config);
    this.ledgerPath = ledgerPath;
  }

  names(): string[] { return Object.keys(this.config.upstreams); }

  freeModels(name: string): string[] {
    const g = this.config.upstreams[name]?.freeMarket;
    return g ? freeMarketModels(g) : [];
  }

  /** A RouteResult-shaped decision the resolver accepts, one candidate per upstream. */
  decision(selected: string): RouteResult {
    const candidates: RouterCandidate[] = this.names().map(id => ({
      id, type: "model", name: id, jev_probability: null, jev_confidence: null, jev_stage: null, router_rank: null,
      router: { available: true, verified: true, verification_status: "verified", verification_source: "smartgateway.config.v1", allowed: true, risk_level: "low", requires_confirmation: false, filtered: false, filter_reason: null },
    }));
    return {
      request_id: "smartgateway-local", decision_id: "smartgateway-local", mode: "decision_only", status: "selected",
      decision: { kind: "choice", question: "smartgateway local target", selected, jev_choice: selected, candidates },
      fallback: { type: null, reason: null }, execution: { enabled: false, status: "not_started" }, raw_jev: null,
      provenance: { jev_provider: "smartgateway-local", candidate_snapshot_hash: "", policy_hash: "" },
    };
  }

  /** Order upstreams for a task: filter by route, then cheapest (FREE first), then best quality. */
  select(request: { route?: GatewayRoute; maxCostUsd?: number; minQuality?: number; order?: string[] }): string[] {
    const maxCost = request.maxCostUsd ?? Number.POSITIVE_INFINITY;
    const minQ = request.minQuality ?? 0;
    const eligible = this.names().filter(n => {
      const u = this.config.upstreams[n]!;
      return (request.route === undefined || u.route === request.route) &&
        u.maxCostUsd <= maxCost && (u.quality ?? 0) >= minQ;
    });
    const rank = (n: string) => { const u = this.config.upstreams[n]!; return u.route === "PERFORMANCE" ? -1 : 1; };
    const cmp = (a: string, b: string) => { const ua = this.config.upstreams[a]!, ub = this.config.upstreams[b]!; return rank(a) - rank(b) || ua.maxCostUsd - ub.maxCostUsd || (ub.quality ?? 0) - (ua.quality ?? 0); };
    if (request.order) {
      // An explicit order is a hard preference: pin it, then append the rest sorted.
      const pinned = request.order.filter(n => eligible.includes(n));
      const rest = eligible.filter(n => !pinned.includes(n)).sort(cmp);
      return [...pinned, ...rest];
    }
    return [...eligible].sort(cmp);
  }

  /** Forward an OpenAI-compatible chat completion to one upstream and record the ledger entry. */
  async complete(name: string, body: Record<string, unknown>, signal?: AbortSignal, streamSink?: (response: Response) => Promise<unknown>): Promise<{ status: number; payload: unknown; entry: LedgerEntry }> {
    const u = this.config.upstreams[name];
    const started = Date.now();
    const digest = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
    const base: LedgerEntry = { ts: new Date().toISOString(), name, model: u?.model ?? "?", route: u?.route ?? "ECONOMY", ok: false, status: 0, latencyMs: 0, promptTokens: 0, completionTokens: 0, costUsd: 0, requestDigest: digest };
    if (!u) return { status: 404, payload: { error: `unknown upstream ${name}` }, entry: this.record({ ...base, error: "unknown upstream" }) };
    let model = u.model;
    const native = !!streamSink && u.freeMarket?.provider === "nous" && body.stream === true;
    if (u.freeMarket) {
      const reject = (reason: string, status = 403) => ({
        status, payload: { error: { message: reason, type: "free_market_guard" } },
        entry: this.record({ ...base, status, error: reason, latencyMs: Date.now()-started }),
      });
      if (typeof body.model !== "string" || !this.freeModels(name).includes(body.model))
        return reject("model not in fresh exact free catalog");
      model = body.model;
      base.model = model;
      // Free-only text/function calls; do not forward billing-sensitive extensions.
      const allowed = new Set(["model","messages","max_tokens","max_completion_tokens","temperature","top_p","stop","frequency_penalty","presence_penalty","seed","stream","tools","tool_choice","parallel_tool_calls","response_format","reasoning","reasoning_effort","include_reasoning"]);
      if (u.freeMarket.provider === "nous") {
        allowed.add("chat_template_kwargs");
        if (native) allowed.add("stream_options");
      }
      if (Object.hasOwn(body,"chat_template_kwargs") && !validThinkingHint(body.chat_template_kwargs))
        return reject("unsupported chat_template_kwargs",400);
      if (Object.hasOwn(body,"stream_options") && (!native || !validStreamOptions(body.stream_options)))
        return reject("unsupported stream_options",400);
      if (Object.keys(body).some(k=>!allowed.has(k)) || (body.stream === true && !native) ||
          !Array.isArray(body.messages) || !body.messages.every(m=>m && typeof m==="object" &&
            ["system","developer","user","assistant","tool"].includes(m.role) &&
            (typeof m.content==="string" || m.content===null || m.content===undefined ||
              Array.isArray(m.content) && m.content.every((part: any)=>part?.type==="text" && typeof part.text==="string")))) return reject("unsupported free-only request",400);
      if (body.tools !== undefined && (!Array.isArray(body.tools) || !body.tools.every(t=>t?.type==="function")))
        return reject("only local function tools allowed",400);
      if (u.apiKeyEnv && !process.env[u.apiKeyEnv]?.trim()) return reject("configured credential unavailable",503);
    }
    const quota = this.quota.get(name);
    if (quota && (quota.until > started || quota.probing)) {
      const retryAfterSeconds = Math.max(1, Math.ceil((quota.until-started)/1000));
      return { status:429, payload:{error:{message:"Upstream rate limit; route cooling down",type:"rate_limit_error",retry_after:retryAfterSeconds}},
        entry:this.record({...base,status:429,error:"quota cooldown",quotaBlocked:true,retryAfterSeconds,latencyMs:Date.now()-started}) };
    }
    if (quota) quota.probing = true;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (u.apiKeyEnv) { const key = process.env[u.apiKeyEnv]; if (key?.trim()) headers.authorization = `Bearer ${key.trim()}`; }
    let status = 502; let payload: unknown; let error: string | undefined; let retryAfterSeconds: number | undefined; let streamMode: LedgerEntry["streamMode"];
    try {
      const response = await fetch(`${u.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ ...body, model }), redirect: "error", signal: signal ?? AbortSignal.timeout(120_000) });
      status = response.status;
      if(native && response.ok && response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        streamMode="native";
        payload=await streamSink!(response);
      } else {
        if(native && response.ok) streamMode="buffered";
        payload = await response.json().catch(() => ({ error: "non-json upstream response" }));
      }
      if (!response.ok) error = `upstream HTTP ${response.status}`;
      if (status === 429) {
        const header = response.headers.get("retry-after");
        const seconds = header === null ? NaN : /^\d+(?:\.\d+)?$/.test(header.trim()) ? Number(header) : (Date.parse(header)-Date.now())/1000;
        const strikes = (this.quota.get(name)?.strikes ?? 0) + 1;
        // Honor the provider's reset; absent a reset hint use bounded exponential backoff.
        retryAfterSeconds = Number.isFinite(seconds) && seconds >= 0 ? Math.max(1,Math.ceil(seconds)) : Math.min(300, 15 * 2 ** Math.min(strikes-1,5));
        this.quota.set(name,{until:Date.now()+retryAfterSeconds*1000,strikes,probing:false});
      }
    } catch (e) { status=502; error = e instanceof Error ? e.message : String(e); }
    // A response that began before a concurrent 429 must not clear that newer cooldown.
    if (quota && status !== 429 && this.quota.get(name) === quota) this.quota.delete(name);
    const usage = (payload as { usage?: { prompt_tokens?: number; completion_tokens?: number } } | undefined)?.usage;
    const pt = Number(usage?.prompt_tokens ?? 0), ct = Number(usage?.completion_tokens ?? 0);
    const cost = u.pricingUsdPerMillion ? (pt * u.pricingUsdPerMillion[0] + ct * u.pricingUsdPerMillion[1]) / 1_000_000 : u.maxCostUsd === 0 ? 0 : NaN;
    const entry = this.record({ ...base, ok: status >= 200 && status < 300, status, latencyMs: Date.now() - started, promptTokens: pt, completionTokens: ct, costUsd: Number.isFinite(cost) ? +cost.toFixed(8) : 0, error, ...(streamMode ? {streamMode,usageReported:usage!==undefined} : {}), ...(retryAfterSeconds === undefined ? {} : {retryAfterSeconds}) });
    return { status, payload, entry };
  }

  private record(entry: LedgerEntry): LedgerEntry {
    this.entries.push(entry);
    if (this.entries.length > 512) this.entries.shift();
    if (this.ledgerPath) void appendFile(this.ledgerPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 }).catch(() => undefined);
    return entry;
  }

  recent(limit = 50): LedgerEntry[] { return this.entries.slice(-limit); }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += b.length; if (size > MAX_BODY) throw new Error("request body too large"); chunks.push(b); }
  return Buffer.concat(chunks).toString("utf8");
}

const send = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(`${JSON.stringify(value)}\n`);
};

function validThinkingHint(x: unknown): boolean {
  if(!x || typeof x!=="object" || Array.isArray(x))return false;
  const t=x as Record<string,unknown>;
  return Object.keys(t).length===1 && typeof t.preserve_thinking==="boolean";
}
function validStreamOptions(x: unknown): boolean {
  if(!x || typeof x!=="object" || Array.isArray(x))return false;
  const o=x as Record<string,unknown>;
  return Object.keys(o).every(k=>k==="include_usage") && (!Object.hasOwn(o,"include_usage") || typeof o.include_usage==="boolean");
}
/** Relay complete SSE events immediately, preserving deltas and tool calls. No fabricated terminal on failure. */
async function relayNativeSse(response: Response,res: ServerResponse,includeUsage:boolean):Promise<unknown>{
  if(!response.body)throw new Error("missing upstream SSE body");
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let pending="",done=false,terminal=false,usage:unknown;
  const write=async (chunk:string)=>{
    if(res.destroyed)throw new Error("client disconnected");
    await new Promise<void>((resolve,reject)=>res.write(chunk,e=>e?reject(e):resolve()));
  };
  res.writeHead(200,{"content-type":"text/event-stream; charset=utf-8","cache-control":"no-cache","x-smartgateway-stream-mode":"native","x-smartgateway-cost-usd":"0"});
  res.flushHeaders();
  try{
    const frame=async (raw:string)=>{
      const data=raw.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).replace(/^ /,"")).join("\n");
      if(!data){await write(raw+"\n\n");return;}
      if(data==="[DONE]"){if(!terminal)throw new Error("SSE ended without terminal choice");done=true;return;}
      if(done)throw new Error("SSE data after terminal");
      const x=JSON.parse(data);
      if(x.error)throw new Error("upstream SSE error");
      if(x.usage!=null)usage=x.usage;
      if(Array.isArray(x.choices)&&x.choices.some((c:any)=>c?.finish_reason!=null))terminal=true;
      if(!includeUsage && x.usage!=null){
        if(Array.isArray(x.choices)&&x.choices.length===0)return;
        delete x.usage;
        await write("data: "+JSON.stringify(x)+"\n\n");
      }else await write(raw+"\n\n");
    };
    while(true){
      const r=await reader.read();
      pending+=r.done?decoder.decode():decoder.decode(r.value,{stream:true});
      let m:RegExpExecArray|null;
      while((m=/\r?\n\r?\n/.exec(pending))){
        if(m.index>MAX_BODY)throw new Error("SSE event too large");
        const raw=pending.slice(0,m.index);pending=pending.slice(m.index+m[0].length);await frame(raw);
      }
      if(pending.length>MAX_BODY)throw new Error("SSE event too large");
      if(r.done)break;
    }
    if(pending.trim())throw new Error("truncated SSE event");
    if(!done||!terminal)throw new Error("incomplete upstream SSE");
    res.end("data: [DONE]\n\n");
    return {usage};
  }catch(e){
    if(!res.destroyed&&!res.writableEnded)res.end('data: {"error":{"message":"upstream stream interrupted","type":"stream_error"}}\n\n');
    throw e;
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}

/** Adapt the transport locally; do not forward unverified provider-specific options. */
function sendBufferedChatSse(res: ServerResponse, payload: unknown, includeUsage: boolean) {
  const c = payload as {id:string;model:string;created:number;choices:Array<{index:number;message:{role?:string;content?:string|null;reasoning_content?:string;tool_calls?:Array<Record<string,unknown>>};finish_reason?:string|null}>;usage?:unknown};
  if (!c || typeof c.id !== "string" || typeof c.model !== "string" || !Array.isArray(c.choices) || !c.choices.length || !c.choices.every(x=>x && x.message && Number.isInteger(x.index) && (x.message.tool_calls === undefined || Array.isArray(x.message.tool_calls))))
    return send(res,502,{error:{message:"invalid upstream chat completion",type:"invalid_upstream_response"}});
  const envelope={id:c.id,object:"chat.completion.chunk",created:c.created,model:c.model};
  const frames:Record<string,unknown>[]=[{...envelope,choices:c.choices.map(({index,message:m})=>({index,delta:{role:m.role??"assistant",...(m.content==null?{}:{content:m.content}),...(typeof m.reasoning_content==="string"?{reasoning_content:m.reasoning_content}:{}),...(m.tool_calls?{tool_calls:m.tool_calls.map((tool,index)=>({...tool,index}))}:{})},finish_reason:null}))},{...envelope,choices:c.choices.map(({index,finish_reason})=>({index,delta:{},finish_reason:finish_reason??"stop"}))}];
  if(includeUsage && c.usage) frames.push({...envelope,choices:[],usage:c.usage});
  res.writeHead(200,{"content-type":"text/event-stream; charset=utf-8","cache-control":"no-cache","x-smartgateway-stream-mode":"buffered"});
  res.end(frames.map(f=>"data: "+JSON.stringify(f)+"\n\n").join("")+"data: [DONE]\n\n");
}

/** Start the multiplexer on loopback. Only 127.0.0.1/[::1] binds are accepted. */
export async function startSmartGateway(gateway: SmartGateway, options: { port: number; host?: string; ledgerPath?: string }): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host)) throw new Error("SmartGateway only binds loopback");
  if (options.ledgerPath) await mkdir(dirname(options.ledgerPath), { recursive: true });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${host}`);
      const parts = url.pathname.split("/").filter(Boolean); // [gw, name, v1, ...rest]
      if (parts[0] !== "gw" || !parts[1]) return send(res, 404, { error: "not_found" });
      if (parts[1] === "_ledger" && req.method === "GET") return send(res, 200, { entries: gateway.recent() });
      const name = parts[1];
      if (!gateway.config.upstreams[name]) return send(res, 404, { error: `unknown upstream ${name}` });
      if (parts[2] !== "v1") return send(res, 404, { error: "expected /gw/<name>/v1" });
      if (req.method === "GET" && parts[3] === "models") {
        const u = gateway.config.upstreams[name]!;
        const models = u.freeMarket ? gateway.freeModels(name) : [name];
        return send(res, 200, { object: "list", data: models.map(id=>({ id, object: "model", owned_by: u.route.toLowerCase() })) });
      }
      if (req.method === "POST" && parts[3] === "chat" && parts[4] === "completions") {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        let bufferedSse=false,includeUsage=false,nativeSse=false;
        if(gateway.config.upstreams[name]!.freeMarket){
          if(!body || typeof body!=="object" || Array.isArray(body)) return send(res,400,{error:"invalid request body"});
          if(Object.hasOwn(body,"name")){
            if(typeof body.name!=="string") return send(res,400,{error:"invalid local request name"});
            delete body.name;
          }
          if(Object.hasOwn(body,"chat_template_kwargs")){
            if(!validThinkingHint(body.chat_template_kwargs))return send(res,400,{error:"unsupported chat_template_kwargs"});
            if(gateway.config.upstreams[name]!.freeMarket?.provider==="nous"){
              res.setHeader("x-smartgateway-forwarded-option","chat_template_kwargs.preserve_thinking");
            }else{
              delete body.chat_template_kwargs;
              res.setHeader("x-smartgateway-ignored-option","chat_template_kwargs.preserve_thinking");
            }
          }
          if(Object.hasOwn(body,"stream") && typeof body.stream!=="boolean") return send(res,400,{error:"invalid stream"});
          if(Object.hasOwn(body,"stream_options")){
            const o=body.stream_options as Record<string,unknown>|null;
            if(body.stream!==true || !validStreamOptions(o)) return send(res,400,{error:"unsupported stream_options"});
            includeUsage=o!.include_usage===true;
            delete body.stream_options;
          }
          if(body.stream===true){
            bufferedSse=true;
            nativeSse=gateway.config.upstreams[name]!.freeMarket?.provider==="nous";
            if(nativeSse)body.stream_options={include_usage:true};
            else body.stream=false;
          }
        }
        const abort=new AbortController();
        res.once("close",()=>{if(!res.writableEnded)abort.abort();});
        const { status, payload, entry } = await gateway.complete(name, body, AbortSignal.any([abort.signal,AbortSignal.timeout(120_000)]),nativeSse?(r)=>relayNativeSse(r,res,includeUsage):undefined);
        if(res.headersSent||res.destroyed)return;
        res.setHeader("x-smartgateway-latency-ms", String(entry.latencyMs));
        res.setHeader("x-smartgateway-cost-usd", String(entry.costUsd));
        if (entry.retryAfterSeconds !== undefined) res.setHeader("retry-after", String(entry.retryAfterSeconds));
        if(status===200 && bufferedSse) return sendBufferedChatSse(res,payload,includeUsage);
        return send(res, status, payload);
      }
      return send(res, 404, { error: "not_found" });
    } catch (e) { if(!res.headersSent&&!res.destroyed)send(res, 400, { error: e instanceof Error ? e.message : String(e) });else if(!res.writableEnded)res.destroy(); }
  });
  await new Promise<void>(resolve => server.listen(options.port, host, resolve));
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : options.port;
  return { server, url: `http://${host}:${actualPort}`, close: () => new Promise(resolve => server.close(() => resolve())) };
}
