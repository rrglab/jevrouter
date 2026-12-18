import {test} from "node:test";
import assert from "node:assert/strict";
import {parseAwesomeFreeApis,AWESOME_FREE_API_ROOT,AWESOME_FREE_API_REVISION} from "../src/awesome-free-ai-apis.js";
import {collectComputeMarket} from "../src/compute-scout.js";
import {discoverCapacityLeads,marketCapacityLeads,rankCapacity} from "../src/capacity-scout.js";
const providers=[{id:"demo",name:"Demo",tier:"permanent",website:"https://example.com",base_url:"https://example.com/v1",quota:"1/day",card:false,openai_compatible:true}];
const model={provider:"demo",id:"a/model",name:"Test",type:"chat",context:100};
const models=[model,model,{...model,id:""},{...model,type:"embedding"},{...model,provider:"local-ollama"}];
const fetcher:typeof fetch=async(url,init)=>{
  assert.equal(init?.redirect,"error");
  if(url===AWESOME_FREE_API_ROOT+"providers.json")return new Response(JSON.stringify(providers));
  if(url===AWESOME_FREE_API_ROOT+"models.json")return new Response(JSON.stringify(models));
  return new Response("",{status:404});
};
test("pinned, deduplicated chat and supplier leads only",async()=>{
  const catalog=parseAwesomeFreeApis(providers,models);
  assert.equal(catalog.models.length,1);assert.equal(catalog.skipped,3);assert.equal(catalog.duplicates,1);
  const s=await collectComputeMarket({sources:["awesome_free_ai_apis"]},{fetch:fetcher});
  assert.equal(s.sources[0]?.status,"partial");assert.equal(s.observations.length,2);
  for(const o of s.observations){assert.equal(o.availability,null);assert.equal(o.priceUsdPerMillionInputTokens,null);assert.equal(o.details.authority,"none");assert.equal(o.details.upstreamRevision,AWESOME_FREE_API_REVISION);}
  const leads=marketCapacityLeads(s);assert.ok(leads.every(l=>l.advertised==="free_or_trial_unverified"&&l.authority==="none"));
  const d=await discoverCapacityLeads(fetcher);assert.equal(d.leads.length,2);assert.ok(d.leads.every(l=>l.authority==="none"));
  assert.deepEqual(rankCapacity([],{route:"FREE",kind:"model",maxCostUsd:0,minQuality:0.8}),[]);
});
test("rejects broken catalogs and does not follow arbitrary provider URLs",async()=>{
  assert.throws(()=>parseAwesomeFreeApis([...providers,...providers],models));
  assert.throws(()=>parseAwesomeFreeApis(providers,[{...model,provider:"other"}]));
  const report=await collectComputeMarket({sources:["awesome_free_ai_apis"]},{fetch:async()=>new Response("{}",{status:200})});
  assert.equal(report.observations.length,0);assert.notEqual(report.sources[0]?.status,"ok");
  const p=parseAwesomeFreeApis([{...providers[0],base_url:"http://localhost:80",website:"https://example.com@evil.test/"}],models);
  assert.equal(p.providers[0]?.baseUrl,null);assert.equal(p.providers[0]?.site,null);
});
