import { createHash } from "node:crypto";
/** Day-ahead spot observations, not a delivered tariff or capacity offer. */
export async function collectEnergyMarket(zones: readonly string[], start: string, end: string, fetcher: typeof fetch = fetch, now = new Date()) {
  if (!zones.length || zones.length > 50 || new Set(zones).size !== zones.length ||
      zones.some(z=>!(/^[A-Z]{2}[A-Za-z0-9-]{0,20}$/).test(z)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) ||
      !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || Date.parse(end)<Date.parse(start) ||
      Date.parse(end)-Date.parse(start)>7*86400000) throw new Error("invalid energy market query");
  const observedAt = now.toISOString();
  const results = await Promise.all(zones.map(async zone=>{
    const url = new URL("https://api.energy-charts.info/price");
    url.search = new URLSearchParams({bzn:zone,start,end}).toString();
    try {
      const response = await fetcher(url.href,{signal:AbortSignal.timeout(15000),redirect:"error"});
      if (!response.ok) throw new Error("HTTP "+response.status);
      const data = await response.json() as {unit?:string;license_info?:string;unix_seconds?:number[];price?:(number|null)[]};
      const t = data.unix_seconds, p = data.price;
      if (data.unit !== "EUR / MWh" || !Array.isArray(t) || !Array.isArray(p) || !t.length || t.length!==p.length ||
          t.some((v,i)=>!Number.isSafeInteger(v) || (i>0 && v<=t[i-1])) ||
          p.some(v=>v!==null && (typeof v!=="number" || !Number.isFinite(v)))) throw new Error("invalid source series");
      const observations=t.map((v,i)=>({deliveryStart:new Date(v*1000).toISOString(),eurPerMwh:p[i]}));
      return {zone,sourceUrl:url.href,status:p.some(v=>v===null)?"partial":"ok",license:data.license_info??null,observations};
    } catch(error) {return {zone,sourceUrl:url.href,status:"unavailable",reason:error instanceof Error?error.message:"unknown",observations:[]};}
  }));
  const payload={kind:"day_ahead_spot_not_delivered_tariff",mode:"read_only",source:"Energy-Charts.info",observedAt,start,end,results};
  return {...payload,digest:createHash("sha256").update(JSON.stringify(payload)).digest("hex")};
}
