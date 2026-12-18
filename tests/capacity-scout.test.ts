import {test} from 'node:test';
import assert from 'node:assert/strict';
import {discoverCapacityLeads,rankCapacity,type QualifiedCapacity} from '../src/capacity-scout.js';
const now=new Date('2026-12-01T09:00:00Z');
const base:QualifiedCapacity={id:'free',kind:'model',provider:'test',route:'FREE',authorizationRef:'auth',verificationRef:'receipt',verifiedAt:now.toISOString(),expiresAt:'2026-12-01T10:00:00Z',available:true,remainingTasks:1,maxCostUsd:0,quality:0.9,connectionId:'conn',quotaPoolId:'pool',hardStopGuaranteed:true,termsApproved:true,privacyApproved:true};
const req={route:'FREE' as const,kind:'model' as const,maxCostUsd:0,minQuality:0.8};
test('free route cannot admit paid, exhausted, expired or unverified candidates',()=>{assert.deepEqual(rankCapacity([base,{...base,id:'paid',route:'ECONOMY',maxCostUsd:0.001},{...base,id:'cost',maxCostUsd:0.001},{...base,id:'expired',expiresAt:now.toISOString()},{...base,id:'exhausted',remainingTasks:0},{...base,id:'unauth',authorizationRef:''},{...base,id:'unverified',verificationRef:''},{...base,id:'stale',verifiedAt:'2026-12-01T07:00:00Z'}],req,now).map(x=>x.id),['free']);});
test('no paid fallback even when free unavailable',()=>{assert.deepEqual(rankCapacity([{...base,id:'paid',route:'ECONOMY',maxCostUsd:0.001}],{...req,maxCostUsd:1},now),[]);});
test('discovery is evidence only and reports failed sources',async()=>{const result=await discoverCapacityLeads(async(url)=>String(url).includes('free-for-dev')?new Response('## VPS\n- [Example](https://example.com) free tier'):new Response('',{status:404}),now);assert.equal(result.leads.length,1);assert.equal(result.leads[0]?.kind,'vps');assert.equal(result.leads[0]?.authority,'none');assert.equal(result.sources.filter(x=>x.status==='unavailable').length,6);});
import {omniRouteLeads} from '../src/capacity-scout.js';
test('pinned upstream ledger imports only fresh documented non-debt leads',()=>{
const e={provider:'a',modelId:'m',claim:'recurring-free-access',checkedAt:'2026-11-29',sourceUrl:'https://example.com/prices',limitations:'account quota'};
const x=omniRouteLeads({schemaVersion:1,debt:['a/debt'],evidence:[e,e,{...e,modelId:'debt'},{...e,modelId:'old',checkedAt:'2026-01-01'},{...e,modelId:'future',checkedAt:'2027-01-01'},{...e,modelId:'bad',sourceUrl:'http://example.com'}]},'a'.repeat(40),now);
assert.equal(x.length,1);assert.equal(x[0]?.authority,'none');assert.equal(x[0]?.offerUrl,e.sourceUrl);
});

import {distinctQuotaTasks,extractOmniCatalog} from '../src/capacity-scout.js';
test('free route requires connection-specific quota, terms, privacy and upstream hard stop',()=>{
for(const patch of [{hardStopGuaranteed:false},{connectionId:''},{quotaPoolId:''},{termsApproved:false},{privacyApproved:false}])
 assert.equal(rankCapacity([{...base,...patch}],req,now).length,0);
});
test('shared quota never counted twice',()=>assert.equal(distinctQuotaTasks([{...base,remainingTasks:10},{...base,id:'b',remainingTasks:8},{...base,id:'c',quotaPoolId:'other',remainingTasks:3}]),11));
test('catalog excludes retired, gated, risky and training offers',()=>{
const row={provider:'a',modelId:'good',tos:'ok',freeType:'recurring-daily'};
const rows=[row,{...row,modelId:'retired',freeType:'discontinued'},{...row,modelId:'gated',gates:['card']},{...row,modelId:'train',trainsOnPrompts:true},{...row,modelId:'risky',tos:'avoid'},{...row,provider:'b'}];
assert.deepEqual(extractOmniCatalog({revision:'a'.repeat(40),curatedAt:'2026-11-27',rows,providerTerms:{b:'avoid'}}).map(x=>x.reference),['a/good']);
});

import {marketCapacityLeads} from '../src/capacity-scout.js';
import {collectComputeMarket} from '../src/compute-scout.js';
test('catalog suppliers and Space endpoints never turn into GPU capacity leads',async()=>{
  const snapshot=await collectComputeMarket({sources:['inference_market_map','zerogpu'],zeroGpuSpaces:['demo/space']},{now:()=>now,fetch:async()=>new Response(JSON.stringify({runtime:{hardware:'zero-a10g'}}))});
  const leads=marketCapacityLeads(snapshot);
  assert.equal(leads.length,121);
  assert.ok(leads.every(x=>x.kind==='other' && x.advertised==='unknown' && x.authority==='none'));
});
