import {test} from "node:test";
import assert from "node:assert/strict";
import {collectEnergyMarket} from "../src/energy-scout.js";
test("energy observations retain negative prices, missing data and attribution",async()=>{
 const mock:typeof fetch=async()=>Response.json({unit:"EUR / MWh",license_info:"CC BY 4.0",unix_seconds:[1767225600,1767226500],price:[-10,null]});
 const r=await collectEnergyMarket(["DE-LU"],"2026-01-01","2026-01-01",mock);
 assert.equal(r.results[0].status,"partial");assert.equal(r.results[0].observations[0].eurPerMwh,-10);
 assert.equal(r.results[0].observations[1].eurPerMwh,null);assert.equal(r.source,"Energy-Charts.info");
 assert.equal(r.kind,"day_ahead_spot_not_delivered_tariff");assert.equal(r.digest.length,64);
});
test("malformed or unavailable price series are not zero-priced energy",async()=>{
 const mock:typeof fetch=async()=>Response.json({unit:"USD",unix_seconds:[1],price:[0]});
 const r=await collectEnergyMarket(["DE-LU"],"2026-01-01","2026-01-01",mock);
 assert.equal(r.results[0].status,"unavailable");assert.equal(r.results[0].observations.length,0);
 await assert.rejects(collectEnergyMarket(["DE-LU","DE-LU"],"2026-01-01","2026-01-01",mock));
});
