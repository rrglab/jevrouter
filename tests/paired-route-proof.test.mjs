import test from "node:test";
import assert from "node:assert/strict";
import { benchmark } from "../scripts/physical-route-benchmark.mjs";
import { assessPairedCompletion } from "../scripts/paired-route-proof.mjs";

const tasks = [
  { taskId: "one", prompt: "p", expected: "PAID", maxTokens: 10 },
  { taskId: "two", prompt: "q", expected: "OVERDUE", maxTokens: 10 },
];
const cohort = { taskClass: "synthetic", seed: 42, tasks };
const route = { routeId:"a", modelId:"m", realization:"cpu-a", region:"private",
  deploymentMode:"local", baseUrl:"http://127.0.0.1:8123/v1", parallelism:1, timeoutMs:1000 };
const routes = [route,{...route,routeId:"b",realization:"cpu-b",baseUrl:"http://127.0.0.1:8124/v1"}];
const response = content => new Response(JSON.stringify({choices:[{message:{content}}]}));
const run = (answer, rr=routes) => benchmark({...cohort,routes:rr},{fetchImpl:async(url,opts)=>
  response(answer(url,JSON.parse(opts.body).messages[0].content))});
const correct = p => p==="p"?"PAID":"OVERDUE";

test("two distinct routes complete the same entire frozen cohort",async()=>{
  const report=await run((url,p)=>correct(p));
  const proof=assessPairedCompletion(cohort,report);
  assert.equal(proof.status,"pass");
  assert.deepEqual(proof.pairs[0].commonAcceptedTaskIds,["one","two"]);
  assert.equal(proof.authority,"measurement_only");
});
test("HTTP 200 alone and disjoint accepted tasks do not establish paired completion",async()=>{
  const report=await run((url,p)=>url.includes("8123") === (p==="p")?correct(p):"wrong");
  const proof=assessPairedCompletion(cohort,report);
  assert.equal(proof.status,"fail");
  assert.deepEqual(proof.routes.map(r=>r.acceptedTaskIds),[["one"],["two"]]);
  assert.deepEqual(proof.pairs[0].commonAcceptedTaskIds,[]);
});
test("a different frozen cohort or fabricated acceptance cannot pass",async()=>{
  const report=await run((url,p)=>correct(p));
  assert.throws(()=>assessPairedCompletion({...cohort,tasks:[{...tasks[0],expected:"WRONG"},tasks[1]]},report),/unmatched benchmark cohort/);
  report.observations[0].tasks[0].response="WRONG";
  assert.throws(()=>assessPairedCompletion(cohort,report),/disagrees with verifier/);
});
test("one route or two aliases of a realization are insufficient",async()=>{
  const only=await run((url,p)=>correct(p),[route]);
  assert.equal(assessPairedCompletion(cohort,only).status,"fail");
  const aliases=await run((url,p)=>correct(p),[route,{...route,routeId:"alias"}]);
  assert.equal(assessPairedCompletion(cohort,aliases).status,"fail");
});
test("duplicate or missing task IDs invalidate evidence",async()=>{
  const report=await run((url,p)=>correct(p));
  report.observations[1].tasks[1].taskId="one";
  assert.throws(()=>assessPairedCompletion(cohort,report),/unmatched or duplicate task IDs/);
});
