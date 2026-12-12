import {test} from "node:test";
import assert from "node:assert/strict";
import {compareComputeArbitrage,acceptanceLower95,type ArbitrageRequest,type ArbitrageOffer} from "../src/index.js";
const now=new Date("2026-01-01T00:00:00Z");
const req:ArbitrageRequest={workloadId:"test",workloadVersion:"v1",acceptedJobs:100,evidenceKind:"scenario",maxEvidenceAgeHours:24,windowHours:2,minQuality:.8,maxP95Ms:100,minSamples:30,baselineId:"gpu",maxTotalUsd:100,allowedRegions:["test"]};
const gpu:ArbitrageOffer={id:"gpu",hardware:"gpu",evidenceKind:"scenario",region:"test",workloadId:"test",workloadVersion:"v1",evidenceRef:"bench",quoteRef:"quote",verifiedAt:now.toISOString(),expiresAt:"2026-01-01T03:00:00Z",attempts:200,accepted:195,p95Ms:20,measuredAttemptsPerHour:1000,availableHours:2,maxAttempts:2000,variableUsdPerAttempt:.1,fixedUsd:10,switchingUsd:0,available:true,termsApproved:true,privacyApproved:true};
const cpu:ArbitrageOffer={...gpu,id:"cpu",hardware:"cpu",p95Ms:80,variableUsdPerAttempt:.02,fixedUsd:0,switchingUsd:2};
const compare=(offers:ArbitrageOffer[],r=req)=>compareComputeArbitrage(r,offers,now);
test("CPU beats GPU on qualified useful work",()=>{const r=compare([gpu,cpu]);assert.equal(r.selectedId,"cpu");assert.ok(r.estimatedSavingsUsd!>0);assert.equal(r.execution,"not_started");});
test("GPU wins when CPU latency fails",()=>assert.equal(compare([gpu,{...cpu,p95Ms:101}]).selectedId,"gpu"));
test("hybrid and NPU use measured end-to-end cost",()=>assert.equal(compare([gpu,cpu,{...cpu,id:"hybrid",hardware:"hybrid",switchingUsd:0},{...cpu,id:"npu",hardware:"npu",switchingUsd:9}]).selectedId,"hybrid"));
test("switching cost erases nominal savings",()=>assert.equal(compare([gpu,{...cpu,switchingUsd:30}]).selectedId,"gpu"));
test("quota, workload, privacy, window, evidence, quality and budget fail closed",()=>{
 for(const bad of [{maxAttempts:10},{workloadVersion:"v2"},{privacyApproved:false},{expiresAt:"2026-01-01T01:00:00Z"},{evidenceRef:""},{accepted:150},{attempts:10,accepted:10},{fixedUsd:200},{verifiedAt:"2026-01-02"},{available:false},{evidenceKind:"observed" as const},{verifiedAt:"2025-12-30"},{measuredAttemptsPerHour:1}]) assert.equal(compare([{...cpu,...bad}]).status,"abstain");
});
test("no baseline means no savings claim",()=>assert.equal(compare([cpu]).estimatedSavingsUsd,null));
test("zero marginal price still needs quota and fixed costs",()=>{assert.equal(compare([{...cpu,variableUsdPerAttempt:0,maxAttempts:0}]).status,"abstain");assert.equal(compare([{...cpu,variableUsdPerAttempt:0}]).ranked[0]?.estimatedTotalUsd,2);});
test("small sample quality uncertainty and invalid counts",()=>{assert.ok(acceptanceLower95(30,30)<acceptanceLower95(200,200));assert.throws(()=>acceptanceLower95(2,1));});
test("duplicate offers and invalid request",()=>{assert.throws(()=>compare([cpu,cpu]));assert.throws(()=>compare([cpu],{...req,acceptedJobs:0}));});

const energy = {billing:"separate_metered" as const,region:"test",evidenceKind:"scenario" as const,meterRef:"meter",tariffRef:"tariff",observedAt:now.toISOString(),validFrom:now.toISOString(),validUntil:"2026-01-01T03:00:00Z",kwhPerAttempt:1,fixedKwh:2,usdPerKwh:.01};
test("energy shifts regional or time-window choice with fixed and variable energy counted",()=>{
 const a={...cpu,id:"cheap",energy};
 const b={...cpu,id:"expensive",energy:{...energy,usdPerKwh:.5}};
 const r=compare([a,b]);assert.equal(r.selectedId,"cheap");
 const best=r.ranked[0]!;assert.equal(best.energyKwh,best.attempts+2);
 assert.ok(Math.abs(best.energyUsd-(best.attempts+2)*.01)<1e-9);
});
test("delayed work is eligible inside deadline only with covered tariff",()=>{
 const a={...cpu,startAt:"2026-01-01T01:00:00Z",executionHours:1,energy:{...energy,validFrom:"2026-01-01T01:00:00Z"}};
 assert.equal(compare([a]).status,"candidate");
 assert.equal(compare([{...a,executionHours:2}]).status,"abstain");
 assert.equal(compare([{...a,energy:{...a.energy,validUntil:"2026-01-01T01:30:00Z"}}]).status,"abstain");
});
test("separate electricity rejects stale, mismatched, incomplete and API evidence",()=>{
 for(const e of [{...energy,region:"other"},{...energy,observedAt:"2025-12-30"},{...energy,tariffRef:""},{...energy,usdPerKwh:-1},{...energy,evidenceKind:"observed" as const}])
  assert.equal(compare([{...cpu,energy:e}]).status,"abstain");
 assert.equal(compare([{...cpu,hardware:"api",energy}]).status,"abstain");
 assert.equal(compare([{...cpu,energy:{...energy,usdPerKwh:5}}]).status,"abstain");
 assert.equal(compare([cpu]).ranked[0]?.energyKwh,null);
});
