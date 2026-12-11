import { test } from "node:test";
import assert from "node:assert/strict";
import { infrastructureStatus, rankResilientCapacity, annotateMarketInfrastructure } from "../src/infrastructure-resilience.js";
import type { ComputeMarketSnapshot } from "../src/compute-scout.js";
import type { QualifiedCapacity } from "../src/capacity-scout.js";
const now = new Date("2026-01-01T00:00:00Z");
const constraint = {blocked:["parent_country:US"], requiredDimensions:["parent_country","identity"]};
const e = {candidateId:"a", dependencies:["parent_country:CH","identity:independent"], coveredDimensions:constraint.requiredDimensions, evidenceRef:"test",validUntil:"2027-01-01T00:00:00Z"};
const verify=()=>true;
test("unknown without host verifier, expired or incomplete",()=>{
 assert.equal(infrastructureStatus("a",[e],constraint,undefined,now),"unknown");
 assert.equal(infrastructureStatus("a",[{...e,validUntil:now.toISOString()}],constraint,verify,now),"unknown");
 assert.equal(infrastructureStatus("a",[{...e,coveredDimensions:["parent_country"]}],constraint,verify,now),"unknown");
 assert.equal(infrastructureStatus("a",[e,e],constraint,verify,now),"unknown");
});
test("verified alternatives and blocked shared dependencies",()=>{
 assert.equal(infrastructureStatus("a",[e],constraint,verify,now),"verified_alternative");
 assert.equal(infrastructureStatus("a",[{...e,dependencies:["parent_country:US","processing_country:DE"]}],constraint,verify,now),"impacted");
});
test("capacity ranking retains qualification and refuses missing evidence",()=>{
 const c:QualifiedCapacity={id:"a",provider:"test",kind:"gpu",route:"ECONOMY",authorizationRef:"a",verificationRef:"v",verifiedAt:now.toISOString(),expiresAt:e.validUntil,available:true,remainingTasks:1,maxCostUsd:1,quality:1};
 const request={route:"ECONOMY",kind:"gpu",maxCostUsd:1,minQuality:1} as const;
 assert.equal(rankResilientCapacity([c],request,[e],constraint,verify,now).candidates.length,1);
 assert.equal(rankResilientCapacity([c],request,[e],constraint,undefined,now).candidates.length,0);
 assert.equal(rankResilientCapacity([{...c,available:false}],request,[e],constraint,verify,now).candidates.length,0);
});
test("catalog region does not imply jurisdiction",()=>{
 const snapshot={digest:"test",observations:[{source:"runpod",reference:"sku",country:"CH"}]} as unknown as ComputeMarketSnapshot;
 assert.equal(annotateMarketInfrastructure(snapshot,[],[e],constraint,verify,now).observations[0]!.status,"unknown");
 assert.equal(annotateMarketInfrastructure(snapshot,[{source:"runpod",reference:"sku",candidateId:"a"}],[e],constraint,verify,now).observations[0]!.status,"verified_alternative");
});

import { JevRouter } from "../src/router.js";
import type { CapabilityManifest, JevProvider } from "../src/types.js";
test("router preserves probabilities and filters shared failure domains",async()=>{
 const provider:JevProvider={name:"test",async decide(){return {answers:{tool:{type:"choice",choice:"b",probabilities:{a:0.2,b:0.8},confidence:0.99}}}}};
 const candidates:CapabilityManifest[]=[{id:"a",name:"a",type:"model",description:"a"},{id:"b",name:"b",type:"model",description:"b"}];
 const router=new JevRouter(provider,{}, {evidence:[e,{...e,candidateId:"b",dependencies:["parent_country:US"]}],constraint,verify,now:()=>now});
 const result=await router.route({request:"test"},candidates);
 assert.equal(result.status,"selected",JSON.stringify(result));
 assert.equal(result.decision.selected,"a");
 assert.equal(result.decision.candidates.find(c=>c.id==="b")!.jev_probability,0.8);
 assert.match(result.decision.candidates.find(c=>c.id==="b")!.router.filter_reason!,/infrastructure:impacted/);
});
