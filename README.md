# AI 판례검색 (case-search)

자연어 사연 → AI 키워드 추출 → **Korean-law-mcp** 경유 국가법령정보센터(law.go.kr) 판례 검색.

## 실행
```bash
cd D:\workspace\case-search
npm install
npm start
# → http://localhost:3000
```

## 데이터 소스: Korean-law-mcp
직접 law.go.kr Open API를 호출하면 **서버 IP 사전 등록**이 필요해 번거롭습니다.
대신 Korean-law-mcp 서버(fly.dev)가 law.go.kr 인증을 대행하므로 로컬 IP 등록 불필요.

`.env` 설정:
```
MCP_URL=https://korean-law-mcp.fly.dev/mcp?oc=ntscas
PORT=3000
```
- `oc=` : open.law.go.kr 계정(이메일 아이디 부분). 본인 계정으로 교체 가능.

### 사용하는 MCP 툴
| 툴 | 용도 |
|----|------|
| `search_decisions` (domain=`precedent`) | 판례 키워드 검색 → 목록(id·사건명·사건번호·법원·선고일) |
| `get_decision_text` (domain=`precedent`) | id로 판결문 본문 → 판결요지/판시사항 추출 |

흐름: `search_decisions` 로 20건 목록 → 각 id별 `get_decision_text` 병렬 조회 → 판결요지 추출 → 프론트 전달.

## 구조
```
index.html   프론트 (검색 UI → /api/cases 호출)
server.js    백엔드 (키워드 추출 + MCP 호출 + 응답 파싱 + 샘플 폴백)
.env         MCP_URL, PORT  (소스에 노출 안 됨, .gitignore)
test-api.js  MCP 직접 호출 검증 스크립트 (구형 - 직접 API용, MCP는 node server.js 로 충분)
package.json
```

## API
- `GET /api/cases?q=사연텍스트` → `{ keywords, simKeywords, cases, total, source }`
- `GET /api/health` → `{ ok, mcp }`

## 비고
- 키워드 추출은 사전 기반 시뮬레이션. "진짜 AI" 교체 시 `server.js`의 `extractKeywords`를 LLM API 호출로 변경.
- MCP 호출 실패 시 샘플 20건으로 자동 폴백.
- 일부 행정·재심결정 사건은 판결요지가 없어 본문이 비어 있을 수 있음(제목·사건번호·선고일은 표시됨).
- 출처 표기 의무: 데이터 활용 시 "법제처/국가법령정보센터" 출처 표기.
- 본 서비스는 참고용이며 법적 자문을 대체하지 않음.