import {createHash} from "node:crypto";

// Data attribution: Awesome Free AI APIs by @RitOnchain - https://github.com/RitOnchain/awesome-free-ai-apis
// CC BY 4.0 https://creativecommons.org/licenses/by/4.0/; normalized subset, not verified account access.
export const AWESOME_FREE_API_REVISION = "be44c5d654178be46d5e28854ef7d224fa5e30d1";
export const AWESOME_FREE_API_SOURCE = "awesome_free_ai_apis" as const;
export const AWESOME_FREE_API_ROOT = "https://raw.githubusercontent.com/RitOnchain/awesome-free-ai-apis/" + AWESOME_FREE_API_REVISION + "/data/";
type Row = Record<string,unknown>;
const object = (v:unknown):v is Row => !!v && typeof v==="object" && !Array.isArray(v);
const id = (v:unknown):v is string => typeof v==="string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(v);
const label = (v:unknown,max=500):string|null => typeof v==="string" && v.trim() && v.length<=max && !/[\x00-\x1f\x7f]/.test(v) ? v : null;
function https(v:unknown):string|null {
  if(typeof v!=="string" || v.length>1000)return null;
  try {const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&!u.hash&&!u.search?u.href:null;} catch{return null;}
}
export function parseAwesomeFreeApis(providers:unknown,models:unknown) {
  if(!Array.isArray(providers)||!providers.length||providers.length>1000||!Array.isArray(models)||!models.length||models.length>20000)throw new Error("invalid catalog arrays");
  const byId=new Map<string,{id:string;name:string;tier:string;site:string|null;baseUrl:string|null;quota:string|null;rateLimit:string|null;verified:string|null;card:boolean|null;openaiCompatible:boolean}>();
  for(const p of providers) {
    if(!object(p)||!id(p.id)||byId.has(p.id)||!label(p.name)||typeof p.tier!=="string"||!["permanent","renewable","trial"].includes(p.tier))throw new Error("invalid provider row");
    byId.set(p.id,{id:p.id,name:label(p.name)!,tier:p.tier,site:https(p.website),baseUrl:https(p.base_url),quota:label(p.quota),rateLimit:label(p.rate_limit),verified:label(p.verified,32),card:typeof p.card==="boolean"?p.card:null,openaiCompatible:p.openai_compatible===true});
  }
  const unique=new Map<string,{provider:string;modelId:string;reference:string;name:string|null;type:string;context:number|null}>();
  let skipped=0,duplicates=0;
  for(const m of models) {
    if(!object(m)||!id(m.provider)||!label(m.type,30))throw new Error("invalid model row");
    // Local tools, non-chat modalities and undocumented model IDs cannot be chat routes.
    if(!byId.has(m.provider)||m.type!=="chat"||!label(m.id,250)||/\s/.test(String(m.id))){skipped++;continue;}
    const reference=m.provider+"/"+m.id;
    if(unique.has(reference)){duplicates++;continue;}
    unique.set(reference,{provider:m.provider,modelId:String(m.id),reference,name:label(m.name),type:"chat",context:typeof m.context==="number"&&Number.isSafeInteger(m.context)&&m.context>0?m.context:null});
  }
  if(!unique.size)throw new Error("empty chat catalog");
  return {providers:[...byId.values()],models:[...unique.values()],rawModelRows:models.length,skipped,duplicates};
}
async function read(fetcher:typeof fetch,name:string,timeoutMs:number) {
  const response=await fetcher(AWESOME_FREE_API_ROOT+name,{redirect:"error",signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok||!response.body)throw new Error("catalog unavailable");
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try {for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2_000_000)throw new Error("catalog too large");chunks.push(part.value);}}
  finally {await reader.cancel();}
  return Buffer.concat(chunks);
}
export async function discoverAwesomeFreeApis(fetcher:typeof fetch=fetch,timeoutMs=12000) {
  const [p,m]=await Promise.all([read(fetcher,"providers.json",timeoutMs),read(fetcher,"models.json",timeoutMs)]);
  return {...parseAwesomeFreeApis(JSON.parse(p.toString("utf8")),JSON.parse(m.toString("utf8"))),providerDigest:createHash("sha256").update(p).digest("hex"),modelDigest:createHash("sha256").update(m).digest("hex")};
}
