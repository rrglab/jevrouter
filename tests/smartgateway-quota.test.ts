import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { SmartGateway, startSmartGateway } from "../src/smartgateway-server.js";
test("429 cooldown blocks repeat requests, honors reset, admits one probe and preserves independent route", async () => {
  let calls=0, other=0;
  const server=createServer((req,res)=>{
    if(req.url?.startsWith("/other/")) {other++;res.writeHead(200,{"content-type":"application/json"});res.end('{"choices":[]}');return;}
    calls++;
    if(calls===1){res.writeHead(429,{"content-type":"application/json","retry-after":"1"});res.end('{"error":{"message":"quota"}}');return;}
    setTimeout(()=>{res.writeHead(200,{"content-type":"application/json"});res.end('{"choices":[]}');},100);
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=(server.address() as import("node:net").AddressInfo).port;
  const gateway=new SmartGateway({schema:"smartgateway.config.v1",upstreams:{
    primary:{baseUrl:`http://127.0.0.1:${port}/v1`,model:"a",route:"FREE",maxCostUsd:0},
    reserve:{baseUrl:`http://127.0.0.1:${port}/other/v1`,model:"b",route:"FREE",maxCostUsd:0}
  }});
  const service=await startSmartGateway(gateway,{port:0});
  const send=(name:string)=>fetch(service.url+`/gw/${name}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:"test"}]})});
  try {
    const first=await send("primary");assert.equal(first.status,429);assert.equal(first.headers.get("retry-after"),"1");await first.json();
    const blocked=await send("primary");assert.equal(blocked.status,429);await blocked.json();assert.equal(calls,1);
    assert.equal(gateway.recent().at(-1)?.quotaBlocked,true);
    const fallback=await send("reserve");assert.equal(fallback.status,200);await fallback.json();assert.equal(other,1);
    await new Promise(resolve=>setTimeout(resolve,1100));
    const both=await Promise.all([send("primary"),send("primary")]);assert.deepEqual(both.map(x=>x.status).sort(),[200,429]);await Promise.all(both.map(x=>x.json()));assert.equal(calls,2);
    const recovered=await send("primary");assert.equal(recovered.status,200);await recovered.json();assert.equal(calls,3);
  } finally {await service.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

