import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {freeMarketModels} from "../src/model-market.js";
import {SmartGateway,parseGatewayConfig,startSmartGateway} from "../src/smartgateway-server.js";

const free={id:"vendor/model:free",pricing:{prompt:"0",completion:"0"}};
function evidence(rows:object[], at=new Date().toISOString()){
 const raw=JSON.stringify({data:rows});
 return {schema:"model-market-catalog.v1",provider:"nous",source_surface_locator:"https://inference-api.nousresearch.com/v1/models",authority:"none",retrieved_at:at,raw_payload_utf8:raw,content_digest:createHash("sha256").update(raw).digest("hex")};
}
test("free catalog excludes paid extras, aliases, expired and non-text models",()=>{
 const rows=[free,{id:"vendor/paid",pricing:free.pricing},{id:"vendor/extra:free",pricing:{...free.pricing,request:"0.01"}},{id:"vendor/old:free",pricing:free.pricing,expiration_date:"2020-01-01"},{id:"vendor/audio:free",pricing:free.pricing,architecture:{output_modalities:["audio"]}}];
 assert.deepEqual(freeMarketModels({provider:"nous",evidence:evidence(rows)}),[free.id]);
 assert.deepEqual(freeMarketModels({provider:"nous",evidence:evidence(rows,"2020-01-01")}),[]);
 assert.deepEqual(freeMarketModels({provider:"nous",evidence:evidence([free,free])}),[]);
});
test("free pool guards each call against current evidence, preserves model, and excludes paid features",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"jev-free-"));
 const path=join(dir,"catalog.json");
 let calls=0;
 let model="";
 let forwarded:any;
 const server=createServer(async(req,res)=>{
  calls++;const chunks=[];for await(const c of req)chunks.push(c);
  const b=JSON.parse(Buffer.concat(chunks).toString()); model=b.model; forwarded=b;
  res.setHeader("content-type","application/json");
  res.end(JSON.stringify({id:"test-completion",model,created:1,choices:[{index:0,message:{role:"assistant",content:"test",reasoning_content:"reason",tool_calls:[{id:"call_1",type:"function",function:{name:"test",arguments:"{}"}}]},finish_reason:"tool_calls"}],usage:{prompt_tokens:1,completion_tokens:1}}));
 });
 await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
 const port=(server.address() as {port:number}).port;
 const gw=new SmartGateway(parseGatewayConfig({schema:"smartgateway.config.v1",upstreams:{pool:{model:"free-market",baseUrl:`http://127.0.0.1:${port}/v1`,route:"FREE",maxCostUsd:0,freeMarket:{provider:"nous",evidencePath:path}}}}));
 const handle=await startSmartGateway(gw,{port:0});
 try{
  await writeFile(path,JSON.stringify(evidence([free])));
  const base=handle.url+"/gw/pool/v1";
  assert.deepEqual((await (await fetch(base+"/models")).json()).data.map((x:any)=>x.id),[free.id]);
  const body={model:free.id,messages:[{role:"user",content:"test"}],stream:false};
  const send=(b:object)=>fetch(base+"/chat/completions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b)});
  assert.equal((await send(body)).status,200);
  assert.equal(model,free.id);assert.equal(calls,1);
  for(const extra of [{model:"vendor/paid"},{plugins:[{id:"web"}]},{tools:[{type:"web_search"}]},{stream:true,stream_options:{extra:true}},{chat_template_kwargs:{preserve_thinking:true,other:true}},{chat_template_kwargs:{preserve_thinking:"true"}},{provider:{order:["paid"]}},{stream:false,stream_options:{include_usage:true}},{messages:[{role:"user",content:[{type:"image_url",image_url:{url:"https://example.com"}}]}]}]){
    assert.ok((await send({...body,...extra})).status>=400);
  }
  const stream=await send({...body,stream:true,stream_options:{include_usage:true},chat_template_kwargs:{preserve_thinking:true},name:"mausbot"});
  assert.equal(stream.status,200);assert.match(stream.headers.get("content-type")!,/text\/event-stream/);
  assert.equal(stream.headers.get("x-smartgateway-stream-mode"),"buffered");
  assert.equal(stream.headers.get("x-smartgateway-forwarded-option"),"chat_template_kwargs.preserve_thinking");
  assert.equal(forwarded.stream,true);assert.deepEqual(forwarded.stream_options,{include_usage:true});assert.deepEqual(forwarded.chat_template_kwargs,{preserve_thinking:true});assert.equal(forwarded.name,undefined);
  const wire=await stream.text();const frames=wire.split("\n\n").filter(x=>x.startsWith("data: {")).map(x=>JSON.parse(x.slice(6)));
  assert.equal(frames[0].choices[0].delta.content,"test");assert.equal(frames[0].choices[0].delta.tool_calls[0].index,0);assert.equal(frames[0].choices[0].delta.reasoning_content,"reason");assert.equal(frames[1].choices[0].finish_reason,"tool_calls");assert.equal(frames[2].usage.prompt_tokens,1);assert.ok(wire.endsWith("data: [DONE]\n\n"));
  const plain=await send({...body,stream:true});assert.equal(plain.status,200);assert.doesNotMatch(await plain.text(),/"usage"/);assert.equal(calls,3);
  await writeFile(path,JSON.stringify(evidence([{...free,pricing:{prompt:"1",completion:"0"}}])));
  assert.equal((await send(body)).status,403);
  assert.equal(calls,3);
  assert.deepEqual((await (await fetch(base+"/models")).json()).data,[]);
 }finally{await handle.close();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
});

test("Nous SSE relays before upstream finishes, records actual usage, and rejects incomplete streams",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"jev-native-"));
 const path=join(dir,"catalog.json");await writeFile(path,JSON.stringify(evidence([free])));
 let release:()=>void=()=>{};let mode="normal";let calls=0;let forwarded:any;
 const server=createServer(async(req,res)=>{
   calls++;const chunks=[];for await(const c of req)chunks.push(c);forwarded=JSON.parse(Buffer.concat(chunks).toString());
   res.writeHead(200,{"content-type":"text/event-stream"});res.write('data: {"choices":[{"index":0,"delta":{"content":"first"},"finish_reason":null}]}\n\n');
   if(mode==="broken"){res.end();return;}
   await new Promise<void>(r=>{release=r;});
   res.end('data: {"choices":[{"index":0,"delta":{"content":"second"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
 const gw=new SmartGateway({schema:"smartgateway.config.v1",upstreams:{pool:{model:"free-market",baseUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`,route:"FREE",maxCostUsd:0,freeMarket:{provider:"nous",evidencePath:path}}}});
 const h=await startSmartGateway(gw,{port:0});const send=()=>fetch(h.url+"/gw/pool/v1/chat/completions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:free.id,messages:[{role:"user",content:"test"}],stream:true,stream_options:{include_usage:true},chat_template_kwargs:{preserve_thinking:true}}),signal:AbortSignal.timeout(5000)});
 try{
   const r=await send();assert.equal(r.headers.get("x-smartgateway-stream-mode"),"native");const rd=r.body!.getReader();const first=await rd.read();assert.match(new TextDecoder().decode(first.value),/first/);assert.doesNotMatch(new TextDecoder().decode(first.value),/second/);
   assert.deepEqual(forwarded.chat_template_kwargs,{preserve_thinking:true});assert.equal(forwarded.stream,true);release();
   let rest="";while(true){const a=await rd.read();if(a.done)break;rest+=new TextDecoder().decode(a.value);}
   assert.match(rest,/second/);assert.match(rest,/prompt_tokens/);assert.match(rest,/\[DONE\]/);await new Promise(r=>setTimeout(r,30));
   assert.equal(gw.recent().at(-1)?.promptTokens,10);assert.equal(gw.recent().at(-1)?.streamMode,"native");assert.equal(gw.recent().at(-1)?.ok,true);
   mode="broken";const broken=await (await send()).text();assert.match(broken,/stream_error/);assert.doesNotMatch(broken,/\[DONE\]/);await new Promise(r=>setTimeout(r,30));assert.equal(gw.recent().at(-1)?.ok,false);assert.equal(calls,2);
 }finally{release();await h.close();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
});
