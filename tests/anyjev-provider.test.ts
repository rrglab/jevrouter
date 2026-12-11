import { test } from "node:test";
import assert from "node:assert/strict";
import { AnyJevProvider } from "../src/provider.js";
import { createProvider } from "../src/runtime.js";

test("maps actual AnyJev batch wire schema to typed decisions and preserves route", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "http://127.0.0.1:8100/v1/decide");
    assert.equal(init?.redirect, "error");
    const {items} = JSON.parse(String(init?.body));
    assert.deepEqual(items.map((i: {kind:string})=>i.kind), ["choice","score","yes_no"]);
    assert.deepEqual(items[0].options, ["read","write"]);
    assert.match(items[0].question, /Read records/);
    assert.equal(items[1].first_level, 0);
    return Response.json({decisions:[
      {answer:"read",index:0,probs:{read:.8,write:.2},route:"one_forward"},
      {answer:"high",index:1,probs:{low:.25,high:.75},route:"cot"},
      {answer:"No",index:1,probs:{Yes:.4,No:.6},route:"one_forward"}
    ]});
  };
  const provider = createProvider("anyjev",{model:"test-tacit"});
  const result = await provider.decide({state:{request:"read"},candidates:[],questions:{
    tool:{criteria:{read:"Read records",write:"Write records"}},
    severity:{type:"score",criteria:["low","high"]},
    safe:{type:"noul",criteria:{true:"safe",false:"unsafe"}}
  }});
  assert.deepEqual(result.answers?.tool,{type:"choice",choice:"read",probabilities:{read:.8,write:.2},confidence:.8,anyjev_route:"one_forward"});
  assert.equal((result.answers?.severity as {score:number}).score,.75);
  assert.equal((result.answers?.safe as {noul:number}).noul,.4);
  assert.equal(result.model_identity,"operator_configured");
});

test("rejects remote endpoints and absent model", () => {
  assert.throws(()=>new AnyJevProvider({endpoint:"https://example.org/v1/decide",model:"x"}),/loopback/);
  assert.throws(()=>new AnyJevProvider({model:""}),/configured model/);
});

test("fails closed on missing or malformed probabilities, invalid selection and route", async t => {
  const original = globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const p = new AnyJevProvider({model:"x"});
  const req = {state:"test",candidates:[],questions:{tool:{criteria:{a:"a",b:"b"}}}};
  for (const decision of [
    {answer:"a",index:0,probs:{a:.7},route:"one_forward"},
    {answer:"a",index:0,probs:{a:.7,b:.7},route:"one_forward"},
    {answer:"a",index:0,probs:{a:.1,b:.9},route:"one_forward"},
    {answer:"a",index:0,probs:{a:.7,b:.3},route:"unknown"},
    {answer:"a",index:1,probs:{a:.7,b:.3},route:"one_forward"},
  ]) {
    globalThis.fetch=async()=>Response.json({decisions:[decision]});
    await assert.rejects(p.decide(req),/Invalid AnyJev/);
  }
  globalThis.fetch=async()=>{throw new Error("unavailable")};
  await assert.rejects(p.decide(req),/unavailable/);
});

test("L0 mode requires explicit level and decider provenance", async t => {
  const original = globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const p = createProvider("anyjev-l0",{model:"local"});
  const req = {state:"test",candidates:[],questions:{tool:{criteria:{a:"a",b:"b"}}}};
  for (const [route,level] of [["one_forward","L0"],["decider","raw"],["decider",undefined]]) {
    globalThis.fetch=async()=>Response.json({decisions:[{answer:"a",index:0,probs:{a:.8,b:.2},route,level}]});
    await assert.rejects(p.decide(req),/Invalid AnyJev/);
  }
  globalThis.fetch=async(url)=>{
    assert.equal(String(url),"http://127.0.0.1:8101/v1/decide");
    return Response.json({decisions:[{answer:"a",index:0,probs:{a:.8,b:.2},route:"decider",level:"L0"}]});
  };
  const r=await p.decide(req);
  assert.equal((r.answers?.tool as {anyjev_level:string}).anyjev_level,"L0");
  assert.equal((r.answers?.tool as {anyjev_route:string}).anyjev_route,"decider");
});

test("AnyJev timeout is configurable and rejects invalid intervals", () => {
  assert.throws(()=>createProvider("anyjev-l0",{model:"x",timeoutMs:0}),/timeout/);
  assert.throws(()=>createProvider("anyjev",{model:"x",timeoutMs:NaN}),/timeout/);
  assert.equal(createProvider("anyjev-l0",{model:"x",timeoutMs:300000}).name,"anyjev-l0:x");
});
