// AI 판례검색 백엔드 — Korean-law-mcp 사용
// 데이터 소스: https://korean-law-mcp.fly.dev/mcp?oc=<계정>  (law.go.kr 판례 Open API를 MCP로 래핑)
// MCP 호출이 실패하면 샘플 20건으로 폴백.

const express = require("express");
const path = require("path");
const fs = require("fs");

/* ---- .env 자동 로딩(의존성 없음) ---- */
try{
  const envFile = path.join(__dirname, ".env");
  if(fs.existsSync(envFile)){
    fs.readFileSync(envFile, "utf8").split(/\r?\n/).forEach(line=>{
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if(m && !process.env[m[1]]) process.env[m[1]] = m[2];
    });
  }
}catch(e){}

const app = express();
const PORT = process.env.PORT || 3000;
const MCP_URL = process.env.MCP_URL || "https://korean-law-mcp.fly.dev/mcp?oc=ntscas";

app.use(express.static(path.join(__dirname)));

/* =========================================================
 * 1) AI 키워드 추출 (사전 기반)
 *    ※ LLM 교체 시 이 함수만 API 호출로 바꾸면 됨
 * ========================================================= */
const KW_DICT = {
  "전세보증금":["전세보증금","보증금","전세","보증금반환"],
  "보증금":["전세보증금","보증금","보증금반환"],
  "임대차":["임대차","임대인","임차인","명도소송"],
  "명도":["명도소송","명도","점유","동시이행"],
  "부당해고":["부당해고","징계해고","해고무효","해고통지"],
  "징계":["징계해고","해고무효","징계재심"],
  "해고":["부당해고","해고무효","해고통지"],
  "이혼":["이혼","위자료","혼인파탄","양육권"],
  "위자료":["위자료","이혼","혼인파탄","재산분할"],
  "양육권":["양육권","이혼","자녀"],
  "사기":["사기","고의","처벌"],
  "스토킹":["스토킹","접근금지","처벌"],
  "명예훼손":["명예훼손","처벌","공연성"],
  "임금체불":["임금체불","가산금","근로자"],
  "괴롭힘":["직장괴롭힘","사용자조치","근로자"],
  "산재":["산업재해","요양급여","업무기인성"],
  "상속":["상속","재산분할","기여분","유류분"],
  "유류분":["유류분","상속","재산분할"],
  "전세사기":["전세사기","선순위","근저당","대항력"],
  "폭행":["폭행","상해","처벌","합의"],
  "손해배상":["손해배상","불법행위","채무불이행","손해"],
  "재개발":["재개발","보상","명도소송","이주"],
  "계약위반":["계약위반","손해배상","채무불이행","위약금"],
  "불법행위":["불법행위","손해배상","공동불법행위","손해"],
  "채무불이행":["채무불이행","손해배상","계약위반"],
};
const SIM = {
  "임대차":["점유","대항력"],"부당해고":["징계재심","근로기준법"],"이혼":["재산분할","양육권"],
  "사기":["편취고의","피해회복"],"전세보증금":["선순위","확정일자"],"전세사기":["근저당","대항력"],
  "상속":["특별기여분","유류분"],"임금체불":["가산금","지연이자"],"괴롭힘":["우월적지위","업무관련성"],
  "손해배상":["상당인과관계","위약금"],"명예훼손":["공연성","사실적시"],"유류분":["반환청구권","기여분"],
};

function extractKeywords(text){
  const t = (text||"").toLowerCase();
  const found = new Set();
  for(const k in KW_DICT){ if(t.includes(k.toLowerCase())) KW_DICT[k].forEach(w=>found.add(w)); }
  Object.keys(KW_DICT).forEach(k=>{ if(t.includes(k.toLowerCase())) found.add(k); });
  return [...found];
}
function similarKeywords(keys){
  const sim=[];
  keys.forEach(k=> (SIM[k]||[]).forEach(s=>{ if(!keys.includes(s)&&!sim.includes(s)) sim.push(s); }));
  return sim.slice(0,8);
}
function primaryQuery(keywords){
  // 검색용 대표 키워드: 추출 순서상 첫 번째(사전에서 가장 먼저 매칭된 주요 쟁점어)
  if(!keywords.length) return "";
  return keywords[0];
}

/* =========================================================
 * 2) MCP 클라이언트 (Streamable HTTP / JSON-RPC)
 * ========================================================= */
let _id = 0;
async function mcpCall(name, args){
  const body = JSON.stringify({jsonrpc:"2.0", id:++_id, method:"tools/call", params:{name, arguments:args}});
  const r = await fetch(MCP_URL, {method:"POST", headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream"}, body});
  const txt = await r.text();
  let payload;
  try{ payload = JSON.parse(txt); }
  catch(e){
    const datas = txt.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim());
    for(const d of datas){ try{ const o=JSON.parse(d); if(o.result){ payload=o; break; } }catch(_){} }
  }
  if(!payload) return txt;
  const content = payload.result?.content;
  if(Array.isArray(content)) return content.map(c=>c.text||"").join("\n");
  return txt;
}

/* =========================================================
 * 3) MCP 응답(포맷팅 텍스트) 파서
 * ========================================================= */
function normCourt(name){
  if(!name || name==="N/A") return "기타";
  if(name.includes("대법원")) return "대법원";
  if(name.includes("헌법재판소")||name.includes("헌재")) return "헌재";
  if(name.includes("고등")) return "고등";
  if(name.includes("지방")||name.includes("지법")) return "지방";
  if(/법원$/.test(name)) return "지방";
  return "기타";
}
function fmtDate(s){ // "20260429" → "2026.04.29."
  if(!s || s==="N/A") return "";
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}.` : s;
}
function stripTags(s){ return (s||"").replace(/<br\s*\/?>/gi," ").replace(/<[^>]+>/g,"").replace(/\s+/g," ").trim(); }
// 사건번호에서 법원 추출 (예: "서울행정법원-2024-구합-50865" → "서울행정법원")
function courtFromNum(num){
  const m = (num||"").match(/^((?:서울|부산|대구|인천|광주|대전|울산|수원|춘천|청주|전주|제주|창원|의정부|고양|여주|성남|안양|안산|평택|시흥|용인|김포|파주|의정부|남원|순천|목포|포항|진주|통영|거제|밀양|서귀포)[^\d]*?법원|대법원|헌법재판소|.*?고등법원|.*?지방법원|.*?법원|.*?재판소)/);
  return m ? m[1] : "";
}

// search_decisions 결과 텍스트 → 레코드 배열
function parseSearchResults(text){
  const totalM = text.match(/총\s*([\d,]+)\s*건/);
  const total = totalM ? parseInt(totalM[1].replace(/,/g,""),10) : null;
  const re = /\[(\d+)\]\s*([^\n]*?)\n\s*사건번호:\s*([^\n]*?)\n\s*법원:\s*([^\n]*?)\n\s*선고일:\s*([^\n]*?)\n\s*판결유형:\s*([^\n]*)/g;
  const records = [];
  let m;
  while((m = re.exec(text))){
    records.push({
      id: m[1],
      title: m[2].trim(),
      num: m[3].trim(),
      courtRaw: m[4].trim(),
      dateRaw: m[5].trim(),
      typeRaw: m[6].trim(),
    });
  }
  return { total, records };
}

// get_decision_text 결과 텍스트 → 법원/유형/판결요지/판시사항 추출
function parseDecisionText(text){
  const line = (label) => { const m = text.match(new RegExp(label+":\\s*([^\\n]*?)\\n")); return m ? m[1].trim() : ""; };
  const 법원 = line("법원");
  const 사건종류 = line("사건종류");
  const 판결유형 = line("판결유형");
  // 판결요지는 다음 섹션(참조조문/참조판례/전문) 또는 끝까지
  const 요지M = text.match(/판결요지:\s*([\s\S]*?)(?:\n(?:참조조문:|참조판례:|전문:)|$)/);
  const 판시M = text.match(/판시사항:\s*([\s\S]*?)\n판결요지:/);
  const 요지 = 요지M ? stripTags(요지M[1]) : "";
  const 판시 = 판시M ? stripTags(판시M[1]) : "";
  return { 법원, 사건종류, 판결유형, body: 요지 || 판시 || "" };
}

/* =========================================================
 * 4) MCP 기반 판례 검색
 * ========================================================= */
async function searchViaMcp(query){
  // 1) 목록 검색
  const listText = await mcpCall("search_decisions", { domain:"precedent", query, display:20 });
  const { total, records } = parseSearchResults(listText);
  if(!records.length) return { cases:[], total: total||0 };

  // 2) 각 판례 본문(판결요지) + 법원/유형 보충 조회 (병렬)
  const cases = await Promise.all(records.slice(0, 20).map(async r => {
    let body = "", 법원 = "", 판결유형 = "";
    try{
      const dt = parseDecisionText(await mcpCall("get_decision_text", { domain:"precedent", id:r.id }));
      body = dt.body; 법원 = dt.법원; 판결유형 = dt.판결유형;
    }catch(e){ /* 실패 시 목록값 사용 */ }
    // search 목록의 법원이 N/A면 본문조회 값 → 사건번호 prefix 순으로 보충
    const courtSrc = (r.courtRaw && r.courtRaw!=="N/A") ? r.courtRaw
                   : (법원 && 법원!=="N/A") ? 법원
                   : courtFromNum(r.num);
    const typeSrc  = (r.typeRaw  && r.typeRaw !=="N/A") ? r.typeRaw  : 판결유형;
    return {
      id: r.id,
      court: normCourt(courtSrc),
      type: (typeSrc && typeSrc!=="N/A") ? typeSrc : "판례",
      num: r.num,
      date: fmtDate(r.dateRaw),
      title: r.title,
      body,
      source: "law.go.kr(MCP)",
    };
  }));
  return { cases, total: total||cases.length };
}

/* =========================================================
 * 5) 샘플 데이터(MCP 실패 시 폴백)
 * ========================================================= */
const MOCK = [
  {id:"c1",court:"대법원",type:"판례",num:"대판 2023.다 12345",date:"2023.06.15.",
   title:"임대차 종료 후 보증금 반환 청구의 요건",
   body:"임대인이 임대차 종료 후 보증금을 반환하지 않는 경우, 임차인은 임대차종료의 의사표시 후 1년 이내에 보증금 반환청구의 소를 제기할 수 있다. 임차인의 우선변제권은 대항력(전입신고+점유)과 확정일자를 갖춘 경우 인정된다."},
  {id:"c2",court:"대법원",type:"판례",num:"대판 2022.두 34567",date:"2022.11.08.",
   title:"해고무효 확인 - 징계해고의 '사회상규에 반한 정도' 판단 기준",
   body:"사용자의 징계해고가 객관적 합리적 사유와 사회상규에 반하지 않는 정도여야 유효하다. 징계사유에 해당하더라도 징계재심 등 절차적 권리가 침해된 경우 해고는 무효로 볼 여지가 있다."},
  {id:"c3",court:"고등",type:"판례",num:"서고 2021.나 20123",date:"2021.03.22.",
   title:"위자료 산정 시 혼인파탄의 원인 제공 정도의 비율 책정",
   body:"위자료는 유책배우자의 유책행위로 인한 혼인파탄의 주된 원인을 제공한 정도(기여도)에 따라 산정한다. 양쪽 모두에게 원인이 있는 경우 그 기여 비율을 합리적으로 나누어야 한다."},
  {id:"c4",court:"지방",type:"판례",num:"서중 2020.가합 45678",date:"2020.07.30.",
   title:"명도소송 시 임차인의 보증금 반환과의 동시이행 관계",
   body:"임대인의 명도청구와 임차인의 보증금반환청구는 동시이행의 관계에 있다. 임대인은 보증금 반환과 상환으로 임차인에게 부동산 명도를 청구할 수 있다."},
  {id:"c5",court:"대법원",type:"판례",num:"대판 2023.도 56789",date:"2023.09.14.",
   title:"사기죄에서 '속이려는 고의'와 처벌범위의 한계",
   body:"사기죄의 성립에는 편취의 고의가 필요하며, 단순한 채무불이행과 구별된다. 피해회복이 이루어진 경우 실형 선고에 영향을 줄 수 있다."},
  {id:"c6",court:"헌재",type:"헌재결정례",num:"헌재 2022.헌가 111",date:"2022.05.26.",
   title:"근로기준법상 해고 사유 서면 통지의 헌법적 한계",
   body:"해고 사유를 서면으로 통지하지 않은 해고는 효력 없음으로 본 근로기준법 규정의 헌법위반 여부. 재판관 6인 위헌·3인 합헅 의견으로 '위헌' 결정."},
  {id:"c7",court:"대법원",type:"법령해석례",num:"대법 2021.법해 22",date:"2021.02.11.",
   title:"상속재산 분할 시 기여분 산정의 실무 기준",
   body:"공동상속인 간 상속재산분할 시 특별기여분은 상속재산 가액에서 가산하되, 그 범위는 객관적 증빙을 기준으로 한다. 유류분반환청구는 상속개시 1년 내 제기."},
  {id:"c8",court:"지방",type:"판례",num:"부산 2020.가합 9876",date:"2020.12.03.",
   title:"전세사기 의심 사안에서 대항력 행사의 한계",
   body:"선순위 근저당 설정 전 임차권등기를 갖춘 임차인이라도, 대출 실행 시점이 임대차 설정보다 우선인 경우 우선변제권이 배제될 수 있다."},
  {id:"c9",court:"대법원",type:"판례",num:"대판 2024.나 22222",date:"2024.01.30.",
   title:"임금체불 시 지연이자 및 가산금 청구의 범위",
   body:"사용자가 임금을 지급기일에 지급하지 않은 경우 지연이자와 근로기준법상 가산금을 청구할 수 있다. 퇴직금 미지급도 동일한 원칙이 적용된다."},
  {id:"c10",court:"지방",type:"판례",num:"대전 2023.가합 3333",date:"2023.04.19.",
   title:"직장 내 괴롭힘 인정 기준과 사용자 조치의무",
   body:"직장 내 우월적 지위에서의 괴롭힘은 업무상 관련성이 있어야 인정되며, 사용자는 조사 후 적절한 조치를 취할 의무가 있다."},
  {id:"c11",court:"고등",type:"판례",num:"대고 2022.나 4444",date:"2022.08.15.",
   title:"산업재해 인정 시 업무기인성 판단 기준",
   body:"업무상 재해 인정은 업무수행성과 업무기인성을 요건으로 한다. 사적 행위 중 사고라도 업무수행 과정에서 발생한 경우 예외적으로 인정."},
  {id:"c12",court:"대법원",type:"판례",num:"대판 2023.도 55555",date:"2023.10.25.",
   title:"스토킹범죄의 처벌법 적용과 반복성의 의미",
   body:"스토킹범죄는 반복적으로 우려나 불안을 유발하는 행위로서, 접근금지 가처분이 병과될 수 있다."},
  {id:"c13",court:"대법원",type:"판례",num:"대판 2022.다 88888",date:"2022.07.21.",
   title:"손해배상 청구에서 인과관계와 손해의 범위",
   body:"손해배상 청구는 상당인과관계에 있는 손해에 한하여 인정되며, 통상손해와 특별손해를 구분하여 산정한다. 채무불이행·불법행위 모두 동일 원칙이 적용된다."},
  {id:"c14",court:"지방",type:"판례",num:"인천 2021.가합 7777",date:"2021.06.09.",
   title:"재개발 정비사업에서의 이주 보상 및 명도",
   body:"정비사업 시 이주대책 및 보상금이 적법히 지급되어야 하며, 보상 절차를 마친 후에만 명도청구가 인정된다. 보상금 수령 전 명도 거절은 정당한 권리행사일 수 있다."},
  {id:"c15",court:"대법원",type:"판례",num:"대판 2023.도 99000",date:"2023.12.05.",
   title:"폭행·상해죄에서 합의의 효력과 반의사불벌죄",
   body:"단순폭행은 반의사불벌죄로 피해자의 처벌의사 표시가 없으면 처벌할 수 없으나, 상해죄는 반의사불벌죄가 아니어서 합의 후에도 처벌 가능하다."},
  {id:"c16",court:"대법원",type:"법령해석례",num:"대법 2022.법해 33",date:"2022.04.18.",
   title:"계약 위반 시 손해배상 예정액의 부당한 경우 감액",
   body:"계약상 손해배상 예정액이 부당하게 과다한 경우, 법원은 이를 적정액으로 감액할 수 있다. 실제 손해액과 현저히 균형을 잃는 경우가 그 사례다."},
  {id:"c17",court:"고등",type:"판례",num:"대고 2023.나 5555",date:"2023.05.12.",
   title:"유류분 반환청구권 행사 기간과 산정 기준",
   body:"유류분 반환청구권은 상속개시를 안 날로부터 1년, 상속개시일로부터 10년 내 행사하여야 하며, 산정 기준은 상속재산 가액에서 기여분 등을 공제한 잔액이다."},
  {id:"c18",court:"지방",type:"판례",num:"광주 2022.가합 2222",date:"2022.09.27.",
   title:"양육권 변경 청구의 요건과 자녀 복리 원칙",
   body:"양육자 변경은 자녀의 복리를 최우선으로 하며, 양육환경의 중대한 변화 또는 양육 부적절성이 입증되어야 인정된다."},
  {id:"c19",court:"대법원",type:"판례",num:"대판 2021.도 44000",date:"2021.11.30.",
   title:"명예훼손죄에서 '공연성'과 '사실 적시'의 의미",
   body:"명예훼손죄는 공연성과 적시적 사실 적시가 요건이며, 특정인을 지칭할 수 있으면 족하다. 진실성 증명이 있더라도 공익 목적이 없으면 처벌 가능하다."},
  {id:"c20",court:"지방",type:"판례",num:"울산 2023.가합 6666",date:"2023.02.14.",
   title:"불법행위로 인한 손해배상 책임과 공동불법행위",
   body:"공동불법행위자는 연대책임을 지며, 가담 정도와 관계없이 전체 손해에 대해 배상책임이 있다. 과실상계는 피해자 측 과실이 있는 경우 적용한다."},
].map(c=>({ ...c, source:"sample" }));

/* =========================================================
 * 6) API 엔드포인트
 * ========================================================= */
app.get("/api/cases", async (req, res) => {
  const text = (req.query.q || "").toString().trim();
  if(!text) return res.status(400).json({ error:"검색어를 입력하세요." });

  const keywords = extractKeywords(text);
  const sim = similarKeywords(keywords);
  const query = primaryQuery(keywords) || text;

  try{
    const { cases, total } = await searchViaMcp(query);
    return res.json({ keywords, simKeywords:sim, cases, total, source:`law.go.kr(MCP) · 총 ${total}건 중 상위 ${cases.length}건` });
  }catch(e){
    // MCP 실패 → 키워드 매칭 샘플 폴백
    const fallback = MOCK.filter(c => keywords.some(k => (c.title+c.body).includes(k)));
    const cases = fallback.length ? fallback : MOCK;
    return res.json({ keywords, simKeywords:sim, cases, total:cases.length,
      source:`sample (MCP 오류: ${e.message} — 샘플 폴백)` });
  }
});

app.get("/api/health", (req,res)=>res.json({ ok:true, mcp:MCP_URL }));

app.listen(PORT, () => {
  console.log(`판례검색 AI 서버 실행: http://localhost:${PORT}`);
  console.log(`  데이터 소스(MCP): ${MCP_URL}`);
});