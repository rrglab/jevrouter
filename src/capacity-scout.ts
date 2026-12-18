import { createHash } from "node:crypto";
import { AWESOME_FREE_API_ROOT, AWESOME_FREE_API_REVISION, AWESOME_FREE_API_SOURCE, discoverAwesomeFreeApis } from "./awesome-free-ai-apis.js";
import { discoverFreeLlmCatalog } from "./freellmapi-catalog.js";
import type { ComputeMarketSnapshot } from "./compute-scout.js";

export const discoverySources = {
  freeForDev: "https://raw.githubusercontent.com/ripienaar/free-for-dev/master/README.md",
  freeLlmListing: "https://raw.githubusercontent.com/richbrianx/free-llm-listing/main/README.md",
  freeLlmApis: "https://raw.githubusercontent.com/mrlupien-ai/free-llm-apis/main/README.md",
  developerInfra: "https://raw.githubusercontent.com/dhaulagani/awesome-free-developer-infra/main/README.md",
  cloudNotebooks: "https://raw.githubusercontent.com/dhaulagani/awesome-free-cloud-notebooks/main/README.md",
} as const;
export type DiscoverySource = keyof typeof discoverySources;
export interface CapacityLead {
  source: string; reference: string; sourceUrl: string; observedAt: string; offerUrl?: string; upstreamRevision?: string;
  kind: "model" | "gpu" | "cpu" | "vps" | "cloud" | "other";
  advertised: "zero_price" | "paid" | "free_or_trial_unverified" | "unknown";
  status: "discovered"; authority: "none";
}
export async function discoverCapacityLeads(fetcher: typeof fetch = fetch, now = new Date()) {
  const observedAt = now.toISOString();
  const results = await Promise.all(Object.entries(discoverySources).map(async ([source, sourceUrl]) => {
    const leads: CapacityLead[] = [];
    try {
      const response = await fetcher(sourceUrl, {redirect:"error", signal:AbortSignal.timeout(12000)});
      if (!response.ok || !response.body) throw new Error("source unavailable");
      const reader = response.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
      try {
        for (;;) { const part = await reader.read(); if (part.done) break;
          size += part.value.length; if (size > 2_000_000) throw new Error("source too large"); chunks.push(part.value); }
      } finally { await reader.cancel(); }
      const body = Buffer.concat(chunks).toString("utf8");
      let section = ""; const seen = new Set<string>();
      for (const line of body.split("\n")) {
        if (/^#{1,6}\s/.test(line)) section = line.slice(0,200);
        if (!/^\s*[-*|]/.test(line) || !/free|trial|credit|always.free|no.cost/i.test(line)) continue;
        const match = line.match(/\[([^\]\n]{1,120})\]\((https:\/\/[^\s)]+)\)/);
        if (!match || seen.has(match[2]!)) continue;
        let url: URL; try { url = new URL(match[2]!); } catch { continue; }
        if (url.username || url.password) continue;
        seen.add(match[2]!);
        const text = section + " " + line;
        const kind = /\b(vps|virtual machine)\b/i.test(text) ? "vps" : /\b(gpu|tpu|cuda)\b/i.test(text) ? "gpu" : /\b(llm|inference|model|ai api)\b/i.test(text) ? "model" : /\bcpu\b/i.test(text) ? "cpu" : /cloud|serverless|hosting/i.test(text) ? "cloud" : "other";
        leads.push({source, sourceUrl, offerUrl: url.href, reference: match[1]!, observedAt, kind, advertised:"free_or_trial_unverified",status:"discovered",authority:"none"});
      }
      return {source,status:"ok" as const,records:leads.length,leads};
    } catch { return {source,status:"unavailable" as const,records:0,leads:[]}; }
  }));
  const freeLlm = await discoverFreeLlmCatalog(fetcher, now);
  const {leads: freeLlmLeads, ...freeLlmStatus} = freeLlm;
  const awesome = await discoverAwesomeFreeApis(fetcher).then(catalog => {
    const make=(reference:string,kind:CapacityLead["kind"],filename:string):CapacityLead=>({source:AWESOME_FREE_API_SOURCE,reference,sourceUrl:AWESOME_FREE_API_ROOT+filename,upstreamRevision:AWESOME_FREE_API_REVISION,observedAt,kind,advertised:"free_or_trial_unverified",status:"discovered",authority:"none"});
    const leads=[...catalog.providers.map(p=>make(p.id,"other","providers.json")),...catalog.models.map(m=>make(m.reference,"model","models.json"))];
    return {source:AWESOME_FREE_API_SOURCE,status:"ok" as const,records:leads.length,leads};
  }).catch(()=>({source:AWESOME_FREE_API_SOURCE,status:"unavailable" as const,records:0,leads:[] as CapacityLead[]}));
  const {leads:awesomeLeads,...awesomeStatus}=awesome;
  return {observedAt,sources:[...results.map(({leads,...status})=>status),freeLlmStatus,awesomeStatus],leads:[...results.flatMap(r=>r.leads),...freeLlmLeads,...awesomeLeads]};
}
export function marketCapacityLeads(snapshot: ComputeMarketSnapshot): CapacityLead[] {
  const digest = createHash("sha256").update(JSON.stringify({now:snapshot.observedAt,results:snapshot.sources,observations:snapshot.observations})).digest("hex");
  if (snapshot.kind !== "market_observations_not_calibrated_capacity" || snapshot.mode !== "read_only" || snapshot.digest !== digest) throw new Error("invalid market snapshot");
  return snapshot.observations.map(o => {
    const kind = o.kind === "model_catalog" ? "model" :
      o.kind === "gpu_capacity" || o.kind === "gpu_offer" || o.kind === "gpu_class" ? "gpu" : "other";
    const prices = kind === "model" ? [o.priceUsdPerMillionInputTokens,o.priceUsdPerMillionOutputTokens] : kind === "gpu" ? [o.priceUsdPerGpuHour] : [];
    const advertised = o.source === AWESOME_FREE_API_SOURCE ? "free_or_trial_unverified" : prices.length > 0 && prices.every(p=>p === 0) ? "zero_price" : prices.some(p=>typeof p==="number" && p>0) ? "paid" : "unknown";
    return {source:o.source,reference:o.reference,sourceUrl:o.sourceUrl,observedAt:o.observedAt,kind,advertised,status:"discovered",authority:"none"};
  });
}

export type CapacityRoute = "FREE" | "INCLUDED" | "ECONOMY" | "PERFORMANCE";
export interface QualifiedCapacity {
  id: string; kind: CapacityLead["kind"]; provider: string; route: CapacityRoute;
  authorizationRef: string; verificationRef: string; verifiedAt: string; expiresAt: string;
  available: boolean; remainingTasks: number; maxCostUsd: number; quality: number;
  connectionId?: string; quotaPoolId?: string; hardStopGuaranteed?: boolean;
  termsApproved?: boolean; privacyApproved?: boolean;
}
export function rankCapacity(capacity: readonly QualifiedCapacity[], request: {route:CapacityRoute;kind:CapacityLead["kind"];maxCostUsd:number;minQuality:number}, now = new Date()): QualifiedCapacity[] {
  if (!["FREE","INCLUDED","ECONOMY","PERFORMANCE"].includes(request.route) || !Number.isFinite(request.maxCostUsd) || request.maxCostUsd < 0 || !Number.isFinite(request.minQuality) || request.minQuality<0 || request.minQuality>1 || !Number.isFinite(+now)) throw new Error("invalid request");
  const ids = new Set<string>();
  for (const c of capacity) { if (!c.id || ids.has(c.id)) throw new Error("duplicate or missing capacity id"); ids.add(c.id); }
  return capacity.filter(c => {
    const verified = Date.parse(c.verifiedAt), expires = Date.parse(c.expiresAt);
    return c.kind===request.kind && c.route===request.route && c.available===true &&
      typeof c.authorizationRef==="string" && !!c.authorizationRef.trim() && typeof c.verificationRef==="string" && !!c.verificationRef.trim() &&
      Number.isFinite(verified) && verified<=+now && +now-verified<=3600000 && expires>+now &&
      Number.isInteger(c.remainingTasks) && c.remainingTasks>0 && Number.isFinite(c.maxCostUsd) && c.maxCostUsd>=0 &&
      c.maxCostUsd<=request.maxCostUsd && (request.route!=="FREE" && request.route!=="INCLUDED" ||
        (c.maxCostUsd===0 && c.hardStopGuaranteed===true && c.termsApproved===true && c.privacyApproved===true &&
        typeof c.connectionId==="string" && !!c.connectionId.trim() && typeof c.quotaPoolId==="string" && !!c.quotaPoolId.trim())) &&
      Number.isFinite(c.quality) && c.quality>=request.minQuality && c.quality<=1;
  }).sort((a,b)=>request.route==="PERFORMANCE"?b.quality-a.quality||a.maxCostUsd-b.maxCostUsd:a.maxCostUsd-b.maxCostUsd||b.quality-a.quality).map(c=>({...c}));
}

/** Import the upstream MIT evidence ledger as discovery only; never execute catalog code. */
export function omniRouteLeads(input: unknown, revision: string, now = new Date()): CapacityLead[] {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("pinned upstream revision required");
  if (!input || typeof input !== "object") throw new Error("invalid ledger");
  const ledger = input as {schemaVersion?:number;evidence?:unknown[];debt?:unknown[]};
  if (ledger.schemaVersion !== 1 || !Array.isArray(ledger.evidence) || !Array.isArray(ledger.debt)) throw new Error("invalid ledger schema");
  const seen = new Set<string>();
  const debt = new Set(ledger.debt);
  const leads: CapacityLead[] = [];
  for (const raw of ledger.evidence) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string,unknown>;
    if (typeof r.provider !== "string" || !r.provider || typeof r.modelId !== "string" || !r.modelId ||
        r.claim !== "recurring-free-access" || typeof r.checkedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.checkedAt) ||
        !Number.isFinite(Date.parse(r.checkedAt)) || Date.parse(r.checkedAt)>+now || +now-Date.parse(r.checkedAt)>90*86400000 ||
        typeof r.sourceUrl !== "string" || typeof r.limitations !== "string" || !r.limitations.trim()) continue;
    const reference = r.provider+"/"+r.modelId;
    if (seen.has(reference) || debt.has(reference)) continue;
    let url:URL; try {url=new URL(r.sourceUrl);} catch {continue;}
    if(url.protocol!=="https:" || url.username || url.password) continue;
    seen.add(reference);
    leads.push({source:"omniroute",reference,sourceUrl:"https://github.com/cheaper-inference/OmniRoute/blob/"+revision+"/config/quality/free-catalog-evidence.json",offerUrl:url.href,upstreamRevision:revision,observedAt:r.checkedAt+"T00:00:00.000Z",kind:"model",advertised:"free_or_trial_unverified",status:"discovered",authority:"none"});
  }
  return leads;
}

/** Shared quota is not additive across models; conservative minimum if readings disagree.
 * This is a planning estimate, not a reservation or dispatch authorization. */
export function distinctQuotaTasks(capacity: readonly QualifiedCapacity[]): number {
  const pools = new Map<string,number>();
  for(const c of capacity) {
    if(!c.quotaPoolId || !c.provider || !c.connectionId || !Number.isSafeInteger(c.remainingTasks) || c.remainingTasks<0) throw new Error("invalid quota pool");
    const key=JSON.stringify([c.provider,c.quotaPoolId]);
    pools.set(key,Math.min(pools.get(key)??c.remainingTasks,c.remainingTasks));
  }
  const total=[...pools.values()].reduce((a,b)=>a+b,0);
  if(!Number.isSafeInteger(total)) throw new Error("quota overflow");
  return total;
}

/** Catalog hints remain inert; paid, retired, ambiguous and gated offers are not automatically eligible. */
export function extractOmniCatalog(input:unknown): CapacityLead[] {
  if(!input || typeof input!=="object") throw new Error("invalid catalog");
  const c=input as {revision?:string;curatedAt?:string;rows?:unknown[];providerTerms?:Record<string,string>};
  if(!c.revision || !/^[a-f0-9]{40}$/.test(c.revision) || !c.curatedAt || !Number.isFinite(Date.parse(c.curatedAt)) || !Array.isArray(c.rows)) throw new Error("invalid catalog schema");
  const out:CapacityLead[]=[]; const seen=new Set<string>();
  for(const item of c.rows) {
    if(!item || typeof item!=="object") continue;
    const row=item as Record<string,unknown>;
    if(typeof row.provider!=="string" || typeof row.modelId!=="string" || row.tos!=="ok" ||
      (c.providerTerms?.[row.provider]!==undefined && c.providerTerms[row.provider]!=="ok") ||
      row.trainsOnPrompts===true || row.eligibilityGate!==undefined || (Array.isArray(row.gates)&&row.gates.length>0) ||
      !["recurring-daily","recurring-monthly","recurring-credit","recurring-uncapped","one-time-initial","keyless"].includes(String(row.freeType))) continue;
    const reference=row.provider+"/"+row.modelId;
    if(seen.has(reference)) continue;
    seen.add(reference);
    out.push({source:"omniroute-catalog",reference,sourceUrl:"https://github.com/cheaper-inference/OmniRoute/blob/"+c.revision+"/open-sse/config/freeModelCatalog.data.ts",upstreamRevision:c.revision,observedAt:c.curatedAt+"T00:00:00.000Z",kind:"model",advertised:"free_or_trial_unverified",status:"discovered",authority:"none"});
  }
  return out;
}
