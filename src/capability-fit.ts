import { acceptanceLower95 } from "./compute-arbitrage.js";

type EvidenceKind = "observed" | "scenario";
export type FitResourceKind = "compute" | "model" | "software" | "perception" | "actuation" | "human" | "transport";
export interface FitRequest {
  workloadId: string; workloadVersion: string;
  /** Ordered, versioned boundary contracts, including input and accepted output. */
  boundaries: readonly string[];
  evidenceKind: EvidenceKind; acceptedJobs: number; windowHours: number;
  maxEvidenceAgeHours: number; minSamples: number; minAcceptance: number;
  maxLatencyMs: number; minLatencySuccess: number; maxTotalUsd: number;
  maxTotalWh?: number; baselineId: string; allowedRegions: readonly string[];
}
interface Evidence {
  evidenceKind: EvidenceKind; workloadId: string; workloadVersion: string;
  evidenceRef: string; quoteRef: string; verifiedAt: string; expiresAt: string;
  available: boolean; termsApproved: boolean; privacyApproved: boolean;
}
export interface FitPool extends Evidence {
  id: string; maxUnits: number; fixedUsd: number; fixedWh: number | null;
}
interface Component extends Evidence {
  id: string; region: string; poolId: string; unitsPerAttempt: number;
  attempts: number; accepted: number;
  /** Observed count meeting this component's declared latency budget. */
  latencySuccesses: number; latencyBudgetMs: number;
  maxAttempts: number; variableUsdPerAttempt: number;
  fixedUsd: number; switchingUsd: number; energyWhPerAttempt: number | null;
  fixedWh: number | null;
}
export interface FitSegment extends Component {
  resourceId: string; kind: Exclude<FitResourceKind, "transport">;
  from: number; to: number; inputContract: string; outputContract: string;
}
export interface FitHandoff extends Component {
  fromResource: string; toResource: string; at: number; contract: string;
}
export interface FitCandidate {
  segmentIds: string[]; handoffIds: string[]; resourceIds: string[];
  estimatedTotalUsd: number; estimatedUsdPerAcceptedJob: number;
  estimatedTotalWh: number | null; attempts: number;
  acceptancePlanningBound: number; latencySuccessPlanningBound: number;
  latencyBudgetMs: number; poolUnits: Record<string, number>;
  evidenceRefs: string[]; quoteRefs: string[];
}
const str = (s: unknown): s is string => typeof s === "string" && !!s.trim();
const num = (n: unknown, min = 0, max = Number.MAX_VALUE): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const int = (n: unknown, min = 0): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= min;
const sum = (xs: number[]) => xs.reduce((a,b)=>a+b,0);
const idsUnique = (xs: readonly {id:string}[]) =>
  xs.every(x=>str(x.id)) && new Set(xs.map(x=>x.id)).size===xs.length;
const resourceKinds = ["compute","model","software","perception","actuation","human"];

/**
 * Exhaustive finite sequential composition, including single-segment baseline.
 * A route is a planning candidate, not dispatch, reservation or authority.
 * Every internal boundary requires explicit handoff evidence, even on one host.
 * The first/last segment quote includes input access and final delivery.
 * Per-component evidence must refer to the same workload population.
 */
export function composeCapabilityFit(
  r: FitRequest, segments: readonly FitSegment[], handoffs: readonly FitHandoff[],
  pools: readonly FitPool[], now = new Date(),
) {
  if (!str(r.workloadId) || !str(r.workloadVersion) || !str(r.baselineId) ||
      !Array.isArray(r.boundaries) || r.boundaries.length < 2 || !r.boundaries.every(str) ||
      !["observed","scenario"].includes(r.evidenceKind) || !int(r.acceptedJobs,1) ||
      !int(r.minSamples,1) || !num(r.windowHours,Number.EPSILON) ||
      !num(r.maxEvidenceAgeHours,Number.EPSILON) || !num(r.minAcceptance,Number.EPSILON,1) ||
      !num(r.maxLatencyMs,Number.EPSILON) || !num(r.minLatencySuccess,Number.EPSILON,1) ||
      !num(r.maxTotalUsd) || (r.maxTotalWh!==undefined && !num(r.maxTotalWh)) ||
      !Array.isArray(r.allowedRegions) || !r.allowedRegions.length || !r.allowedRegions.every(str) ||
      !Number.isFinite(+now) || !Number.isFinite(+now+r.windowHours*3600000))
    throw new Error("invalid fit request");
  if (!idsUnique([...segments,...handoffs]) || !idsUnique(pools))
    throw new Error("duplicate or missing component/pool id");
  const end = r.boundaries.length-1;
  const reject: {id:string; reason:string}[] = [];
  function evidence(e: Evidence) {
    const at=Date.parse(e.verifiedAt), expiry=Date.parse(e.expiresAt);
    return e.evidenceKind===r.evidenceKind && e.workloadId===r.workloadId &&
      e.workloadVersion===r.workloadVersion && str(e.evidenceRef) && str(e.quoteRef) &&
      e.available===true && e.termsApproved===true && e.privacyApproved===true &&
      Number.isFinite(at) && at<=+now && (+now-at)/3600000<=r.maxEvidenceAgeHours &&
      Number.isFinite(expiry) && expiry>=+now+r.windowHours*3600000;
  }
  const poolMap=new Map<string,FitPool>();
  for(const p of pools) {
    if(evidence(p) && int(p.maxUnits,1) && num(p.fixedUsd) && (p.fixedWh===null || num(p.fixedWh))) poolMap.set(p.id,p);
    else reject.push({id:p.id,reason:"pool_evidence_or_capacity"});
  }
  function component(c: Component) {
    return evidence(c) && r.allowedRegions.includes(c.region) && poolMap.has(c.poolId) &&
      int(c.unitsPerAttempt,1) && int(c.attempts,r.minSamples) && int(c.accepted) &&
      c.accepted<=c.attempts && int(c.latencySuccesses) && c.latencySuccesses<=c.attempts &&
      num(c.latencyBudgetMs) && int(c.maxAttempts,1) && num(c.variableUsdPerAttempt) &&
      num(c.fixedUsd) && num(c.switchingUsd) &&
      (c.energyWhPerAttempt===null || num(c.energyWhPerAttempt)) && (c.fixedWh===null || num(c.fixedWh));
  }
  const validSegments=segments.filter(s=>{
    const ok=component(s) && str(s.resourceId) && resourceKinds.includes(s.kind) &&
      int(s.from) && int(s.to,1) && s.from<s.to && s.to<=end &&
      s.inputContract===r.boundaries[s.from] && s.outputContract===r.boundaries[s.to];
    if(!ok) reject.push({id:s.id,reason:"segment_evidence_or_contract"});
    return ok;
  });
  const validHandoffs=handoffs.filter(h=>{
    const ok=component(h) && str(h.fromResource) && str(h.toResource) &&
      int(h.at,1) && h.at<end && h.contract===r.boundaries[h.at];
    if(!ok) reject.push({id:h.id,reason:"handoff_evidence_or_contract"});
    return ok;
  });
  let best: FitCandidate|null=null, baseline: FitCandidate|null=null;
  let evaluatedPaths=0, feasiblePaths=0;
  const rejectedPaths: Record<string,number> = {};
  const fail = (reason:string) => { rejectedPaths[reason]=(rejectedPaths[reason]??0)+1; };
  const better=(a:FitCandidate,b:FitCandidate) =>
    a.estimatedTotalUsd<b.estimatedTotalUsd ||
    (a.estimatedTotalUsd===b.estimatedTotalUsd &&
      (a.acceptancePlanningBound>b.acceptancePlanningBound ||
      (a.acceptancePlanningBound===b.acceptancePlanningBound &&
       JSON.stringify([a.segmentIds,a.handoffIds]).localeCompare(JSON.stringify([b.segmentIds,b.handoffIds]))<0)));
  function evaluate(ss:FitSegment[], hs:FitHandoff[]) {
    evaluatedPaths++;
    const cs:Component[]=[...ss,...hs];
    // Union bound on failure: no assumed independence. Individual Wilson bounds
    // are estimates, not a simultaneous confidence guarantee for the chain.
    const bound=(count:(c:Component)=>number) =>
      Math.max(0,1-sum(cs.map(c=>1-acceptanceLower95(count(c),c.attempts))));
    const acceptance=bound(c=>c.accepted), latencySuccess=bound(c=>c.latencySuccesses);
    const latency=sum(cs.map(c=>c.latencyBudgetMs));
    if(acceptance<r.minAcceptance || latencySuccess<r.minLatencySuccess || latency>r.maxLatencyMs) {
      fail("quality_or_latency"); return;
    }
    const attempts=Math.ceil(r.acceptedJobs/acceptance);
    if(!int(attempts,1) || cs.some(c=>attempts>c.maxAttempts)) {fail("component_capacity");return;}
    const usage=new Map<string,number>();
    for(const c of cs) usage.set(c.poolId,(usage.get(c.poolId)??0)+attempts*c.unitsPerAttempt);
    if([...usage].some(([id,n])=>!int(n,1)||n>poolMap.get(id)!.maxUnits)) {fail("shared_pool_capacity");return;}
    const cost=sum(cs.map(c=>c.fixedUsd+c.switchingUsd+attempts*c.variableUsdPerAttempt))+
      sum([...usage.keys()].map(id=>poolMap.get(id)!.fixedUsd));
    const usedPools=[...usage.keys()].map(id=>poolMap.get(id)!);
    const energy=cs.some(c=>c.energyWhPerAttempt===null||c.fixedWh===null)||usedPools.some(p=>p.fixedWh===null)?null:
      attempts*sum(cs.map(c=>c.energyWhPerAttempt!))+sum(cs.map(c=>c.fixedWh!))+sum(usedPools.map(p=>p.fixedWh!));
    if(!num(cost)||cost>r.maxTotalUsd) {fail("budget");return;}
    if((energy!==null&&!num(energy)) || (r.maxTotalWh!==undefined&&(energy===null||energy>r.maxTotalWh))) {
      fail("energy");return;
    }
    const candidate:FitCandidate={
      segmentIds:ss.map(s=>s.id),handoffIds:hs.map(h=>h.id),resourceIds:ss.map(s=>s.resourceId),
      estimatedTotalUsd:cost,estimatedUsdPerAcceptedJob:cost/r.acceptedJobs,
      estimatedTotalWh:energy,attempts,acceptancePlanningBound:acceptance,
      latencySuccessPlanningBound:latencySuccess,latencyBudgetMs:latency,
      poolUnits:Object.fromEntries(usage),evidenceRefs:[...cs,...usedPools].map(c=>c.evidenceRef),
      quoteRefs:[...cs,...usedPools].map(c=>c.quoteRef),
    };
    feasiblePaths++;
    if(ss.length===1 && ss[0].id===r.baselineId) baseline=candidate;
    if(!best||better(candidate,best)) best=candidate;
  }
  function walk(at:number, ss:FitSegment[], hs:FitHandoff[]) {
    if(at===end) {evaluate(ss,hs);return;}
    for(const s of validSegments) {
      if(s.from!==at) continue;
      if(!ss.length) {walk(s.to,[s],[]);continue;}
      const previous=ss[ss.length-1];
      for(const h of validHandoffs) {
        if(h.at===at && h.fromResource===previous.resourceId && h.toResource===s.resourceId)
          walk(s.to,[...ss,s],[...hs,h]);
      }
    }
  }
  walk(0,[],[]);
  // TS cannot infer assignments inside recursive closures.
  const selected=best as FitCandidate|null, base=baseline as FitCandidate|null;
  return {status:selected?"candidate" as const:"abstain" as const,authority:"analysis_only" as const,
    execution:"not_started" as const,evidenceKind:r.evidenceKind,workloadId:r.workloadId,
    workloadVersion:r.workloadVersion,selected,baseline:base,
    estimatedSavingsUsd:selected&&base?base.estimatedTotalUsd-selected.estimatedTotalUsd:null,
    evaluatedPaths,feasiblePaths,rejectedComponents:reject,rejectedPaths,
    limitations:["Sequential finite catalog; no parallel scheduling or reservation.",
      "Component confidence estimates are not joint confidence or end-to-end verification.",
      "Batch completion, cost and energy are estimates; missing energy is unknown.",
      "Pool limits must represent non-overlapping real quotas for the entire window.",
      "Actual chain quality, latency, transfer and accepted output must be independently measured."]};
}
