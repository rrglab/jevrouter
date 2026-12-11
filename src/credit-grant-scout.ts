import { createHash } from "node:crypto";

export type GrantProgram = readonly [id: string, name: string, url: string, requiredFields: readonly string[]];
function validatePrograms(programs: readonly GrantProgram[]) {
  if (!Array.isArray(programs) || !programs.length || new Set(programs.map(p=>p[0])).size!==programs.length ||
      programs.some(p=>!Array.isArray(p)||p.length!==4||!present(p[0])||!present(p[1])||!present(p[2])||!p[2].startsWith("https://")||!Array.isArray(p[3])||p[3].some(f=>!present(f)))) throw new Error("invalid program catalog");
}
export const GRANT_STAGES = ["discovery","eligibility","application","activation","verification","allocation","renewal"] as const;
type Stage = typeof GRANT_STAGES[number];
type Evidence = { reference: string; observedAt: string };
type Award = { awardId: string; unit: string; remaining: number; expiresAt: string; terms: string; workload: string; maxCashCost: number; measuredCashCost: number };
export type GrantEvent = { program: string; stage: Stage; evidence: Evidence; outcome: string; award?: Award; project?: string; amount?: number };
export type GrantProfile = Record<string,string>;
const present = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown): number => typeof v === "string" ? Date.parse(v) : NaN;
const nonnegative = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function grantReport(programs: readonly GrantProgram[], profile: GrantProfile = {}, events: GrantEvent[] = [], now = new Date()) {
  validatePrograms(programs);
  if (!profile || typeof profile !== "object" || Array.isArray(profile) || !Array.isArray(events)) throw new Error("invalid profile or events");
  const known = new Set<string>(programs.map(p=>p[0]));
  if (events.some(e=>!e || !known.has(e.program))) throw new Error("unknown program");
  const awards = new Set<string>();
  return { kind: "credit_grant_scout", authority: "decision_only", observedAt: now.toISOString(),
    programs: programs.map(([id,name,url,fields],i)=>{
      const missing = fields.filter(f=>!present(profile[f]));
      let stage: Stage = "discovery", award: Award | undefined, allocated = 0, last = -Infinity, verifiedAt = -Infinity, balanceAt = -Infinity;
      let reviewStatus = "pending";
      const allocations: {project:string; amount:number}[] = [];
      for (const e of events.filter(e=>e.program===id)) {
        const at = time(e.evidence?.observedAt);
        if (!present(e.evidence?.reference) || !Number.isFinite(at) || at<last || at>now.getTime()) throw new Error("invalid evidence: "+id);
        last=at;
        if (e.stage==="discovery" && stage==="discovery" && e.outcome==="observed") continue;
        if (e.stage==="eligibility" && stage==="discovery" && ["ineligible","blocked","pending"].includes(e.outcome)) {reviewStatus=e.outcome; continue;}
        if (e.stage==="eligibility" && stage==="discovery" && e.outcome==="eligible" && missing.length===0) {stage=e.stage; reviewStatus="eligible"; continue;}
        if (e.stage==="application" && stage==="eligibility" && e.outcome==="submitted") {stage=e.stage; continue;}
        if (e.stage==="application" && stage==="application" && ["pending","approved","rejected"].includes(e.outcome)) {reviewStatus=e.outcome; continue;}
        if (e.stage==="activation" && stage==="application" && e.outcome==="activated" && reviewStatus==="approved") {stage=e.stage; continue;}
        if (e.stage==="verification" && stage==="activation" && e.outcome==="verified") {
          const a=e.award;
          if (!a || !present(a.awardId) || awards.has(a.awardId) || !present(a.unit) || !nonnegative(a.remaining) || !present(a.terms) || !present(a.workload) || !nonnegative(a.maxCashCost) || !nonnegative(a.measuredCashCost) || a.measuredCashCost>a.maxCashCost || !(time(a.expiresAt)>at)) throw new Error("invalid award evidence: "+id);
          awards.add(a.awardId); award={...a}; verifiedAt=at; balanceAt=at; stage=e.stage; continue;
        }
        if (e.stage==="allocation" && (stage==="verification" || stage==="allocation" || stage==="renewal") && e.outcome==="allocated" && award && time(award.expiresAt)>at && at-balanceAt<=30*86400000 && present(e.project) && nonnegative(e.amount) && e.amount>0 && allocated+e.amount<=award.remaining) {
          allocated+=e.amount; allocations.push({project:e.project,amount:e.amount}); stage=e.stage; continue;
        }
        if (e.stage==="renewal" && (stage==="verification" || stage==="allocation" || stage==="renewal") && award) {
          if (e.outcome==="balance_observed" && nonnegative(e.amount)) {
            // Provider balance is evidence of currently available units, independent of prior reservations.
            // Existing reservations remain conservatively deducted until reconciled outside this ledger.
            award.remaining=e.amount; balanceAt=at; stage="renewal"; continue;
          }
          if (e.outcome==="reviewed") {stage=e.stage; continue;}
          if (e.outcome==="new_cycle" && time(award.expiresAt)<=at) {award=undefined; allocated=0; allocations.length=0; stage="discovery"; reviewStatus="pending"; continue;}
        }
        throw new Error("invalid transition or allocation: "+id+" "+e.stage);
      }
      const days = award ? Math.ceil((time(award.expiresAt)-now.getTime())/86400000) : null;
      const balanceFresh=!!award && now.getTime()-balanceAt<=30*86400000;
      const remaining = award && balanceFresh && time(award.expiresAt)>now.getTime() ? Math.max(0,award.remaining-allocated) : 0;
      return {id,name,url,priority:i+1,stage,missingProfileFields:missing,eligibility:stage==="discovery"?"unverified":"evidence_recorded",reviewStatus,balanceFresh,verifiedAt:Number.isFinite(verifiedAt)?new Date(verifiedAt).toISOString():null,award:award??null,allocations,allocatable:remaining,daysToExpiry:days,renewalDue:days!==null&&(days<=30||remaining===0),nextAction:stage==="discovery"?(missing.length?"complete_profile_and_check_terms":"verify_eligibility_against_terms"):stage==="eligibility"?"submit_application":stage==="application"?(reviewStatus==="approved"?"activate_approved_award":reviewStatus==="rejected"?"review_rejection":"follow_up_application"):stage==="activation"?"verify_balance_terms_and_workload_cost":remaining>0?"allocate_or_review_balance":"review_renewal"};
    }),
  };
}

export function draftGrantApplication(programs: readonly GrantProgram[], program: string, profile: GrantProfile) {
  const row=grantReport(programs,profile).programs.find(p=>p.id===program);
  if (!row) throw new Error("unknown program");
  return { kind:"application_draft_not_submitted", program:row.name, source:row.url, missing:row.missingProfileFields, fields:Object.fromEntries(programs.find(p=>p[0]===program)![3].map(k=>[k,present(profile[k])?profile[k]:null])), reviewRequired:true };
}

/** Public, credential-free HTTP checks. Reachability and candidate links are not eligibility or awards. */
export async function discoverGrantPrograms(programs: readonly GrantProgram[], fetcher: typeof fetch = fetch) {
  validatePrograms(programs);
  return Promise.all(programs.map(async ([id,name,url])=>{
    const observedAt=new Date().toISOString();
    try {
      const response=await fetcher(url,{signal:AbortSignal.timeout(20000),redirect:"follow"});
      const body=await response.text();
      const candidates=[...new Set(Array.from(body.matchAll(/href=["']([^"'#]+)["']/gi),m=>m[1]!).filter(s=>/grant|credit|startup|funding|access.call|accelerator/i.test(s)).map(s=>{try {const u=new URL(s,response.url||url); return u.protocol==="https:"&&u.hostname===new URL(url).hostname?u.href:null;}catch{return null;}}).filter((s):s is string=>!!s))];
      return {id,name,url,observedAt,httpStatus:response.status,status:response.ok?"reachable":"http_error",digest:hash(body),candidateLinks:candidates};
    } catch {return {id,name,url,observedAt,status:"network_error",candidateLinks:[]};}
  }));
}
