// Korean-law-mcp 직접 호출 검증 스크립트
// 실행:  node test-api.js [검색어]
const fs = require("fs"), path = require("path");

const envFile = path.join(__dirname, ".env");
if(fs.existsSync(envFile)){
  fs.readFileSync(envFile,"utf8").split(/\r?\n/).forEach(l=>{
    const m=l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)\s*$/);
    if(m && !process.env[m[1]]) process.env[m[1]]=m[2];
  });
}
const MCP_URL = process.env.MCP_URL || "https://korean-law-mcp.fly.dev/mcp?oc=ntscas";
const query = process.argv[2] || "보증금";
let _id=0;

async function mcpCall(name,args){
  const r=await fetch(MCP_URL,{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:++_id,method:"tools/call",params:{name,arguments:args}})});
  const txt=await r.text();
  let p; try{p=JSON.parse(txt)}catch(e){const d=txt.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim());for(const x of d){try{const o=JSON.parse(x);if(o.result){p=o;break}}catch(_){}}}
  if(!p) return txt;
  const c=p.result?.content; return Array.isArray(c)?c.map(x=>x.text||"").join("\n"):txt;
}

(async()=>{
  console.log(`MCP: ${MCP_URL}\n검색어: ${query}\n`);
  const list = await mcpCall("search_decisions",{domain:"precedent",query,display:5});
  console.log("=== search_decisions ===");
  console.log(list.slice(0,800));
  const idm = list.match(/\[(\d+)\]/);
  if(idm){
    console.log("\n=== get_decision_text (id="+idm[1]+") ===");
    const dt = await mcpCall("get_decision_text",{domain:"precedent",id:idm[1]});
    console.log(dt.slice(0,800));
  }
})().catch(e=>console.log("ERR",e.message));