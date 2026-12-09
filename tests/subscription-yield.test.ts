import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAntigravityUsage, parseCodexObservation, rankSubscriptionRoutes, type SubscriptionRequest } from "../src/subscription-yield.js";
const now=1000;
const group=(name:string,left:number)=>({name,buckets:[
  {window:"weekly",remaining_fraction:left,reset_time:"1970-01-01T02:00:00Z"},
  {window:"5h",remaining_fraction:1}]});
const payload={status:"SUCCESS",command:{name:"usage",data:{groups:[
  group("Gemini Models",.5),group("Claude and GPT models",.9)]}}};
test("observes distinct Antigravity pools, does not infer billing",()=>{
  const p=parseAntigravityUsage(payload,now);
  assert.equal(p.length,2); assert.equal(p[0]!.includedOnly,false);
  assert.equal(p[1]!.windows["5h"].resetAt,null);
  assert.deepEqual(parseAntigravityUsage({status:"SUCCESS",command:{name:"usage",data:{groups:[group("Gemini Models",.5),group("Gemini Models",.6)]}}},now),[]);
});
test("malformed and timezone-free quota evidence rejected",()=>{
  const p=structuredClone(payload); p.command.data.groups[0]!.buckets[0]!.reset_time="1970-01-01T02:00:00";
  assert.deepEqual(parseAntigravityUsage(p,now),[]);
  assert.deepEqual(parseAntigravityUsage(null,now),[]);
});
test("Codex sanitized source and two windows",()=>{
  const s={provider:"openai_codex",eligible:true,reason:"observed_subscription_headroom",observed_at:now,
    windows:{primary:{left_percent:77,resets_at:2000},secondary:{left_percent:42,resets_at:5000}}};
  assert.equal(parseCodexObservation(s)?.windows.weekly.remaining,.42);
  assert.equal(parseCodexObservation({...s,eligible:false}),null);
});
function req():SubscriptionRequest{
  const pools=parseAntigravityUsage(payload,now).map(p=>({...p,includedOnly:true}));
  const ids=["gemini-a","gemini-b","claude"];
  return {now,task:{taskClass:"code",minimumQuality:.8},pools,
    benchmarks:ids.map(modelId=>({modelId,taskClass:"code",region:"fixture",deploymentMode:"api",
      acceptedRate:.9,costUsdPerAttempt:0,p95LatencyMs:100,sampleSize:30,evidenceId:"synthetic"})),
    routes:ids.map((modelId,i)=>({routeId:modelId,modelId,poolId:pools[i===2?1:0]!.poolId,
      approved:true,quotaCost:{"5h":.1,weekly:i===2?.2:.1}}))};
}
test("fallback deduplicates shared pools, keeps quality floor",()=>{
  const input=req(); const r=rankSubscriptionRoutes(input);
  assert.deepEqual(r.candidates.map(c=>c.routeId),["gemini-a","claude"]);
  assert.deepEqual(rankSubscriptionRoutes({...input,excludedPools:[input.pools[0]!.poolId]}).candidates.map(c=>c.routeId),["claude"]);
  assert.equal(rankSubscriptionRoutes({...input,task:{...input.task,minimumQuality:.95}}).status,"abstain");
});
test("stale unknown billing and insufficient quota abstain",()=>{
  const input=req();
  assert.equal(rankSubscriptionRoutes({...input,now:now+301}).status,"abstain");
  assert.equal(rankSubscriptionRoutes({...input,pools:input.pools.map(p=>({...p,includedOnly:false}))}).status,"abstain");
  assert.equal(rankSubscriptionRoutes({...input,routes:input.routes.map(r=>({...r,quotaCost:{"5h":.1,weekly:1}}))}).status,"abstain");
});
