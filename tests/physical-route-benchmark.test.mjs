import test from "node:test";
import assert from "node:assert/strict";
import { benchmark } from "../scripts/physical-route-benchmark.mjs";

const route = {routeId:"a",modelId:"m",realization:"cpu",region:"private",deploymentMode:"local",
  baseUrl:"http://127.0.0.1:8123/v1",parallelism:2,timeoutMs:1000};
const tasks = [{taskId:"1",prompt:"p",expected:"PAID",maxTokens:10},
 {taskId:"2",prompt:"q",expected:"OVERDUE",maxTokens:10}];
const input = {taskClass:"W3",tasks,routes:[route],seed:42};
const sse = str => new Response(str,{headers:{"content-type":"text/event-stream"}});
test("records correctness, first token, unknown full cost and failed attempts",async()=>{
 let calls=0;
 const result=await benchmark(input,{fetchImpl:async(url,opts)=>{
   const body=JSON.parse(opts.body);assert.equal(body.seed,42); assert.equal(opts.redirect,"error");
   calls++;
   return body.messages[0].content==="p" ?
     sse('data: {"choices":[{"delta":{"content":"PAID"}}]}\n\ndata: [DONE]\n\n') :
     new Response("busy",{status:429,headers:{"x-smartgateway-cost-usd":"0"}});
 }});
 assert.equal(calls,2);
 const o=result.observations[0];
 assert.equal(o.summary.accepted,1);assert.equal(o.tasks[0].accepted,true);assert.notEqual(o.tasks[0].ttftMs,null);
 assert.equal(o.tasks[1].error,"http_429");assert.equal(o.tasks[1].providerCostUsd,0);
 assert.equal(o.tasks[0].totalCostUsd,null);assert.equal(o.summary.totalCostUsd,null);
});
test("same cohort across routes; different expected answer changes identity",async()=>{
 const fetchImpl=async()=>new Response(JSON.stringify({choices:[{message:{content:"PAID"}}]}));
 const a=await benchmark({...input,routes:[route,{...route,routeId:"b"}]},{fetchImpl});
 assert.equal(a.observations[0].cohortId,a.observations[1].cohortId);
 assert.equal(a.observations[0].tasks[0].ttftMs,null);
 const b=await benchmark({...input,tasks:[{...tasks[0],expected:"OTHER"},tasks[1]]},{fetchImpl});
 assert.notEqual(a.cohortId,b.cohortId);
});
test("incomplete stream never counts as accepted",async()=>{
 const r=await benchmark({...input,tasks:[tasks[0]]},{fetchImpl:async()=>sse('data: {"choices":[{"delta":{"content":"PAID"}}]}\n\n')});
 assert.equal(r.observations[0].tasks[0].accepted,false);
 assert.equal(r.observations[0].tasks[0].error,"request_or_stream_failed");
});
test("rejects duplicate tasks, non-loopback routes and missing credentials before calls",async()=>{
 const fetchImpl=async()=>{throw Error("unexpected call");};
 await assert.rejects(benchmark({...input,tasks:[tasks[0],tasks[0]]},{fetchImpl}),/duplicate task/);
 await assert.rejects(benchmark({...input,routes:[{...route,baseUrl:"https://example.com/v1"}]},{fetchImpl}),/invalid or duplicate route/);
 await assert.rejects(benchmark({...input,routes:[{...route,apiKeyEnv:"MY_KEY"}]},{fetchImpl,env:{}}),/credential unavailable/);
});


test("JSON semantics respect exact keys and unordered string sets, never duplicate answers",async()=>{
 const tasks=[{taskId:"j",prompt:"json",expected:'{"a":1,"b":2}',maxTokens:20,verification:"json"},
 {taskId:"s",prompt:"set",expected:'["a","b"]',maxTokens:20,verification:"json-set"},
 {taskId:"d",prompt:"dupe",expected:'["a","b"]',maxTokens:20,verification:"json-set"}];
 const outputs={json:'{"b":2,"a":1}',set:'["b","a"]',dupe:'["a","b","a"]'};
 const r=await benchmark({...input,tasks},{fetchImpl:async(url,opts)=>
   new Response(JSON.stringify({choices:[{message:{content:outputs[JSON.parse(opts.body).messages[0].content]}}]}))});
 assert.equal(r.observations[0].summary.accepted,2);
 assert.equal(r.observations[0].tasks[2].accepted,false);
});
