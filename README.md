# bookshelves-server

북카드(`nagi-bookcard`)·북셸프 위젯(`bookshelves-client`)이 함께 쓰는 작은 Express 서버.
Render에 배포되어 있고, 책 검색과 노션 저장을 중계합니다.

- 라이브: https://bookshelves-server.onrender.com
- (무료 플랜이라 한동안 요청이 없으면 잠들고, 첫 요청이 30초쯤 걸릴 수 있습니다.)

## 엔드포인트

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| GET | `/api/search?q=제목` | 카카오 책 검색(최대 50건) + Google Books 보조. 응답은 책 객체 배열 |
| GET | `/api/img?url=...` | 표지 이미지 프록시(CORS 허용). kakaocdn.net / daumcdn.net / aladin.co.kr 만 허용 |
| GET | `/api/health` | 상태와 키 설정 여부 |
| POST | `/api/notion/databases` | 노션 데이터베이스 목록 |
| POST | `/api/notion/save` | 검색 결과를 노션 페이지로 저장 |

### 검색 응답 필드

```json
{
  "title": "채식주의자",
  "author": "한강",
  "cover": "https://t1.daumcdn.net/lbook/image/...",
  "description": "…",
  "publisher": "창비",
  "genre": "",
  "toc": "",
  "isbn": "9788937462788",
  "publishedAt": "2007-10-30",
  "link": "https://search.daum.net/search?w=bookpage&bookId=..."
}
```

`genre`·`toc`는 카카오가 주지 않아 대부분 비어 있습니다(Google 보조 결과가 있으면 `genre`가 채워질 수 있음).

## 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `KAKAO_REST_KEY` | 권장 | 카카오 REST API 키. `KAKAO_REST_API_KEY`, `KAKAO_API_KEY` 이름도 인식 |
| `GOOGLE_BOOKS_KEY` | 선택 | Google Books API 키. 없으면 키 없이 호출(일일 쿼터가 빨리 소진됨) |
| `PORT` | 선택 | 기본 3000 (Render가 자동 주입) |

키가 없어도 클라이언트가 `X-Kakao-Key` 헤더나 `?k=` 쿼리로 자기 키를 보내면 검색됩니다.
우선순위: **헤더 > 쿼리 > 서버 환경변수**.

> 2026-10-30 알라딘 OpenAPI 서비스가 종료되어, 기존 알라딘 프록시를 카카오 책 검색으로 교체했습니다.
> 알라딘 시절의 `TTB_KEY` 환경변수는 더 이상 쓰이지 않습니다.

## 로컬 실행

```bash
npm install
KAKAO_REST_KEY=발급받은키 npm start   # http://localhost:3000
npm test                              # node --test (모의 카카오 서버로 매핑·폴백 검증)
```

`KAKAO_BOOK_API_URL` / `GOOGLE_BOOKS_API_URL` 환경변수로 테스트용 모의 서버를 가리킬 수 있습니다.
