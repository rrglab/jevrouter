import { test } from "node:test";
import assert from "node:assert/strict";
import { type GrantProgram, grantReport, draftGrantApplication, discoverGrantPrograms, type GrantEvent } from "../src/credit-grant-scout.js";
const programs: GrantProgram[] = [["example","Example program","https://example.org/grants",["entity","website"]],["other","Other program","https://example.net/grants",["entity","product"]]];
const now=new Date("2026-12-11T00:00:00Z");
const evidence={reference:"synthetic-test-receipt",observedAt:"2026-12-01T00:00:00Z"};
const profile=Object.fromEntries(programs.flatMap(p=>p[3].map(f=>[f,"synthetic"])));
const event=(stage:GrantEvent["stage"],outcome:string,extra:Partial<GrantEvent>={}):GrantEvent=>({program:"example",stage,outcome,evidence,...extra});
const verified=[event("eligibility","eligible"),event("application","submitted"),event("application","approved"),event("activation","activated"),event("verification","verified",{award:{awardId:"synthetic-1",unit:"GPU-hours",remaining:100,expiresAt:"2026-12-31",terms:"research only",workload:"test",maxCashCost:0,measuredCashCost:0}})];
test("catalog priorities and no inferred awards",()=>{const r=grantReport(programs,{},[],now);assert.equal(r.programs.length,2);assert.equal(r.programs[0]?.id,"example");assert.ok(r.programs.every(p=>p.allocatable===0&&p.eligibility==="unverified"));});
test("draft never invents missing facts",()=>{const d=draftGrantApplication(programs,"other",{website:"example.org"});assert.equal(d.fields.product,null);assert.equal(d.reviewRequired,true);});
test("no activation or allocation without evidence chain",()=>{assert.throws(()=>grantReport(programs,profile,[verified[3]!],now));assert.throws(()=>grantReport(programs,{},verified,now));});
test("verified award with unit, cost and terms; bounded allocation",()=>{const r=grantReport(programs,profile,[...verified,event("allocation","allocated",{project:"synthetic",amount:30})],now).programs[0]!;assert.equal(r.allocatable,70);assert.equal(r.renewalDue,true);assert.throws(()=>grantReport(programs,profile,[...verified,event("allocation","allocated",{project:"x",amount:101})],now));});
test("expired grants cannot be allocated",()=>{assert.equal(grantReport(programs,profile,verified,new Date("2027-01-01")).programs[0]?.allocatable,0);});
test("future and unsupported evidence rejected",()=>{assert.throws(()=>grantReport(programs,profile,[event("eligibility","eligible",{evidence:{...evidence,observedAt:"2027-01-01"}})],now));assert.throws(()=>grantReport(programs,profile,[...verified.slice(0,4),event("verification","verified")],now));});
test("public checks report links and transport failures separately",async()=>{const records=await discoverGrantPrograms(programs,async (url)=>{if(new URL(String(url)).hostname==="example.net")throw Error("offline");return new Response('<a href="/startup/credit">credit</a>',{status:200});});assert.equal(records.length,2);assert.equal(records[1]?.status,"network_error");assert.equal(records[0]?.status,"reachable");assert.ok(records[0]?.candidateLinks.length);});

test("approval required before activation and stale balance unavailable",()=>{assert.throws(()=>grantReport(programs,profile,[verified[0]!,verified[1]!,verified[3]!],now));assert.equal(grantReport(programs,profile,verified,new Date("2027-01-05")).programs[0]?.allocatable,0);});
