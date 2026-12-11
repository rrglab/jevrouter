import test from "node:test";
import assert from "node:assert/strict";
import {composeCapabilityFit, type FitRequest, type FitSegment, type FitHandoff, type FitPool} from "../src/capability-fit.js";
const now=new Date("2026-01-01T00:00:00Z");
const ev={evidenceKind:"scenario" as const,workloadId:"demo",workloadVersion:"1",
  evidenceRef:"synthetic-evidence",quoteRef:"synthetic-quote",verifiedAt:now.toISOString(),
  expiresAt:"2026-01-02T00:00:00Z",available:true,termsApproved:true,privacyApproved:true};
const request:FitRequest={...ev,boundaries:["raw:v1","features:v1","result:v1"],acceptedJobs:100,
  windowHours:1,maxEvidenceAgeHours:24,minSamples:30,minAcceptance:.9,
  maxLatencyMs:100,minLatencySuccess:.9,maxTotalUsd:100,baselineId:"baseline",allowedRegions:["example"]};
const pool=(id:string,maxUnits=1000):FitPool=>({...ev,id,maxUnits,fixedUsd:0,fixedWh:0});
const component={...ev,region:"example",unitsPerAttempt:1,attempts:1000,accepted:1000,
  latencySuccesses:1000,latencyBudgetMs:10,maxAttempts:1000,variableUsdPerAttempt:.01,
  fixedUsd:0,switchingUsd:0,energyWhPerAttempt:.1,fixedWh:0};
const a:FitSegment={...component,id:"a",poolId:"shared",kind:"perception",resourceId:"camera",from:0,to:1,inputContract:"raw:v1",outputContract:"features:v1"};
const b:FitSegment={...component,id:"b",poolId:"shared",kind:"model",resourceId:"gpu",from:1,to:2,inputContract:"features:v1",outputContract:"result:v1"};
const direct:FitSegment={...component,id:"baseline",poolId:"base",kind:"model",resourceId:"api",from:0,to:2,inputContract:"raw:v1",outputContract:"result:v1",variableUsdPerAttempt:.2,energyWhPerAttempt:.5};
const link:FitHandoff={...component,id:"link",poolId:"transport",fromResource:"camera",toResource:"gpu",at:1,contract:"features:v1"};
const pools=[pool("shared"),pool("base"),pool("transport")];
const run=(r=request,ss=[a,b,direct],hs=[link],ps=pools)=>composeCapabilityFit(r,ss,hs,ps,now);
test("composes heterogeneous segments, includes transfer and compares baseline",()=>{
  const x=run(); assert.deepEqual(x.selected?.segmentIds,["a","b"]);
  assert.deepEqual(x.selected?.handoffIds,["link"]);
  assert.equal(x.selected?.attempts,102);
  assert.ok(x.estimatedSavingsUsd!>0); assert.equal(x.evaluatedPaths,2);
  assert.equal(x.authority,"analysis_only"); assert.equal(x.execution,"not_started");
});
test("shared quota not double counted",()=>{
  const x=run(request,[a,b,direct],[link],[pool("shared",150),pool("base"),pool("transport")]);
  assert.deepEqual(x.selected?.segmentIds,["baseline"]);assert.equal(x.rejectedPaths.shared_pool_capacity,1);
});
test("missing/incompatible handoff cannot compose",()=>{
  for(const hs of [[],[{...link,contract:"wrong"}],[{...link,fromResource:"other"}]]) {
    assert.deepEqual(run(request,[a,b,direct],hs).selected?.segmentIds,["baseline"]);
  }
});
test("transfer overhead reverses naive stage choice",()=>{
  const x=run(request,[a,b,direct],[{...link,variableUsdPerAttempt:1}]);
  assert.deepEqual(x.selected?.segmentIds,["baseline"]);
});
test("quality and latency combined conservatively",()=>{
  const x=run(request,[{...a,accepted:950},{...b,accepted:950},direct],[link]);
  assert.deepEqual(x.selected?.segmentIds,["baseline"]); assert.equal(x.rejectedPaths.quality_or_latency,1);
  const y=run(request,[a,b,direct],[{...link,latencyBudgetMs:95}]);
  assert.deepEqual(y.selected?.segmentIds,["baseline"]);
});
test("unknown energy never becomes zero",()=>{
  const x=run(request,[{...a,energyWhPerAttempt:null},b,direct]);
  assert.equal(x.selected?.estimatedTotalWh,null);
  const y=run({...request,maxTotalWh:100},[{...a,energyWhPerAttempt:null},b,direct]);
  assert.deepEqual(y.selected?.segmentIds,["baseline"]);
});
test("stale or scenario evidence rejected for observed decision",()=>{
  assert.equal(run({...request,evidenceKind:"observed"}).status,"abstain");
  const x=run(request,[{...a,verifiedAt:"2025-01-01T00:00:00Z"},b]);
  assert.equal(x.status,"abstain");
  assert.equal(run(request,[{...a,quoteRef:""},b]).status,"abstain");
});
test("no implicit handoff within same host",()=>{
  assert.equal(run(request,[a,{...b,resourceId:"camera"}],[]).status,"abstain");
});
test("fixed pool cost charged once",()=>{
  const x=run(request,[a,b],[link],[{...pool("shared"),fixedUsd:2},pool("transport")]);
  assert.ok(Math.abs(x.selected!.estimatedTotalUsd-(2+3*.01*x.selected!.attempts))<1e-9);
});
test("full segment may cover several boundaries; invalid contracts or duplicate IDs fail",()=>{
  assert.equal(run(request,[{...direct,outputContract:"wrong"}]).status,"abstain");
  assert.throws(()=>run(request,[a,a]));
});
test("missing policy or pool evidence fails closed",()=>{
  assert.equal(run(request,[a,b],[{...link,privacyApproved:false}]).status,"abstain");
  assert.equal(run(request,[a,b],[link],[pool("shared"),{...pool("transport"),quoteRef:""}]).status,"abstain");
});

test("offline CLI returns a synthetic candidate",async()=>{
  const {spawnSync}=await import("node:child_process");
  const result=spawnSync(process.execPath,["dist/cli.js","compute","fit","--input","examples/capability-fit-scenario.json","--as-of",now.toISOString()],{encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).selected.segmentIds,["capture","infer"]);
});

test("fixed energy is counted once per pool, unknown fixed energy fails energy limit",()=>{
  const ps=[{...pool("shared"),fixedWh:2},pool("transport")];
  const x=run(request,[{...a,fixedWh:3},b],[link],ps);
  assert.ok(Math.abs(x.selected!.estimatedTotalWh!-(.3*x.selected!.attempts+5))<1e-9);
  assert.equal(run({...request,maxTotalWh:100},[a,b],[link],[{...pool("shared"),fixedWh:null},pool("transport")]).status,"abstain");
});
test("CLI refuses observed backdating",async()=>{
  const {spawnSync}=await import("node:child_process");
  const {mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const dir=mkdtempSync(join(tmpdir(),"fit-cli-"));
  try {
    const path=join(dir,"input.json");
    writeFileSync(path,JSON.stringify({request:{...request,evidenceKind:"observed"},segments:[a,b],handoffs:[link],pools}));
    const result=spawnSync(process.execPath,["dist/cli.js","compute","fit","--input",path,"--as-of",now.toISOString()],{encoding:"utf8"});
    assert.equal(result.status,1);assert.match(result.stderr,/scenario-only/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
