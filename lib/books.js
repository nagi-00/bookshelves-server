// 책 검색 핵심 로직 (의존성 없음 · node-fetch 사용)
// 2026-10-30 알라딘 OpenAPI 서비스 종료 대응: 카카오(다음 책) 검색을 주력, Google Books를 보조로 사용한다.
// 반환 형태는 기존 알라딘 프록시와 동일한 필드(title/author/cover/description/publisher/genre/toc)에
// isbn, link, publishedAt을 더한 배열이다.
//
// 필요한 환경변수:
//   KAKAO_REST_KEY (또는 KAKAO_REST_API_KEY / KAKAO_API_KEY) — developers.kakao.com > 내 애플리케이션 > 앱 키 > REST API 키
//   GOOGLE_BOOKS_KEY (선택) — 없어도 동작한다.
import fetch from 'node-fetch';

const KAKAO_URL = 'https://dapi.kakao.com/v3/search/book';
const GOOGLE_URL = 'https://www.googleapis.com/books/v1/volumes';
const KAKAO_PAGE_SIZE = 50;

// 테스트에서 로컬 모의 서버를 가리킬 수 있게 열어 둔다.
const kakaoUrl = () => process.env.KAKAO_BOOK_API_URL || KAKAO_URL;
const googleUrl = () => process.env.GOOGLE_BOOKS_API_URL || GOOGLE_URL;

// 환경변수 이름이 도구마다 달라서 흔한 이름을 모두 받아준다.
export function kakaoKeyFromEnv() {
  return (
    process.env.KAKAO_REST_KEY ||
    process.env.KAKAO_REST_API_KEY ||
    process.env.KAKAO_API_KEY ||
    ''
  ).trim();
}

// 카카오 썸네일(R120x174)은 영수증·카드에 쓰기엔 화질이 부족하다.
// URL의 fname에 담긴 원본 주소를 그대로 사용한다.
export function upscaleKakaoCover(url) {
  if (!url) return '';
  try {
    const m = String(url).match(/[?&]fname=([^&]+)/);
    if (m) {
      const original = decodeURIComponent(m[1]);
      // fname은 http로 오는 경우가 많다. https 페이지에서 혼합 콘텐츠로 막히지 않게 올려준다.
      if (/^https?:\/\//.test(original)) return original.replace(/^http:\/\//, 'https://');
    }
  } catch (e) { /* 파싱 실패 시 썸네일을 그대로 사용 */ }
  return url;
}

// 카카오는 저자/역자를 배열로 준다. 기존 알라딘 표기("홍길동, 김철수 옮김")에 맞춰 합친다.
function joinAuthors(authors, translators) {
  const list = [];
  if (Array.isArray(authors)) list.push(...authors);
  if (Array.isArray(translators) && translators.length) {
    list.push(...translators.map((t) => t + ' 옮김'));
  }
  return list.join(', ').replace(/\s*\(.*?\)/g, '').trim();
}

// HTML 엔티티를 먼저 풀고 태그를 지운다 (카카오 contents에 <b>나 &lt;p&gt;가 섞여 온다)
function stripTags(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ISBN13만 뽑아낸다. 카카오는 "8983711892 9788983711892" 형태로 둘을 함께 준다.
export function pickIsbn13(isbnField) {
  const parts = String(isbnField || '').trim().split(/\s+/);
  const thirteen = parts.find((p) => p.length === 13);
  return thirteen || parts[0] || '';
}

// 카카오 datetime("2014-11-17T00:00:00.000+09:00")을 "2014-11-17"로 줄인다.
function pickDate(datetime) {
  const m = String(datetime || '').match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : '';
}

// 카카오는 분류를 주지 않으므로 제목·소개 글로 대략적인 장르를 추정한다.
// (알라딘 categoryName 자리에 들어가던 값을 최대한 비슷하게 유지)
const GENRE_RULES = [
  ['소설', /소설|novel|fiction|장편|단편/],
  ['에세이', /에세이|essay|산문/],
  ['시', /시집|poetry|시모음/],
  ['자기계발', /자기계발|습관|동기부여|self[- ]?help/],
  ['경제/경영', /경제|경영|투자|주식|비즈니스|business|finance/],
  ['과학', /과학|물리|화학|생물|천문|science|physics/],
  ['역사', /역사|조선|고려|history/],
  ['철학', /철학|philosophy/],
  ['심리학', /심리|psychology/],
  ['예술', /예술|미술|사진|디자인|art|design/],
  ['컴퓨터/IT', /프로그래밍|컴퓨터|소프트웨어|코딩|programming|algorithm/],
  ['만화', /만화|웹툰|comic|manga/],
  ['어린이', /동화|어린이|children|kids/]
];

function inferGenre(title, description) {
  const text = (String(title || '') + ' ' + String(description || '')).toLowerCase();
  return GENRE_RULES.filter(([, re]) => re.test(text)).map(([name]) => name).join(' > ');
}

export async function searchKakao(query, key) {
  const apiKey = (key && key.trim()) || kakaoKeyFromEnv();
  if (!apiKey) return { error: 'no_key' };

  const url = kakaoUrl()
    + '?query=' + encodeURIComponent(query)
    + '&size=' + KAKAO_PAGE_SIZE;

  const resp = await fetch(url, {
    headers: { Authorization: 'KakaoAK ' + apiKey }
  });

  if (resp.status === 401 || resp.status === 403) {
    return { error: 'key_rejected' };
  }
  if (resp.status === 429) {
    return { error: 'rate_limited' };
  }
  if (!resp.ok) return { error: 'upstream_failed' };

  let data;
  try { data = await resp.json(); }
  catch (e) { return { error: 'parse_failed' }; }

  const docs = (data && data.documents) || [];
  return docs.map((d) => {
    const title = stripTags(d.title || '');
    const description = stripTags(d.contents || '');
    return {
      title,
      author: joinAuthors(d.authors, d.translators),
      cover: upscaleKakaoCover(d.thumbnail || ''),
      description,
      publisher: d.publisher || '',
      genre: inferGenre(title, description),
      toc: '',                      // 카카오는 목차를 주지 않는다
      isbn: pickIsbn13(d.isbn),
      publishedAt: pickDate(d.datetime),
      link: d.url || ''             // 다음 책 상세 페이지
    };
  });
}

async function searchGoogle(query) {
  const key = process.env.GOOGLE_BOOKS_KEY;
  const url = googleUrl()
    + '?q=' + encodeURIComponent('intitle:' + query)
    + '&maxResults=40&country=KR&printType=books'
    + (key ? '&key=' + encodeURIComponent(key) : '');

  const resp = await fetch(url);
  if (!resp.ok) return [];

  let data;
  try { data = await resp.json(); }
  catch (e) { return []; }

  const items = (data && data.items) || [];
  return items.map((it) => {
    const v = it.volumeInfo || {};
    const img = v.imageLinks || {};
    const ids = v.industryIdentifiers || [];
    const isbn13 = (ids.find((x) => x.type === 'ISBN_13') || {}).identifier || '';
    return {
      title: stripTags(v.title || ''),
      author: (v.authors || []).join(', '),
      // Google 표지는 http로 오고 zoom=1이 기본이다. https + 조금 더 크게.
      cover: String(img.thumbnail || '').replace('http://', 'https://').replace('&zoom=1', '&zoom=2'),
      description: stripTags(v.description || ''),
      publisher: v.publisher || '',
      genre: (v.categories || []).join(' > '),
      toc: '',
      isbn: isbn13,
      publishedAt: v.publishedDate || '',
      link: v.infoLink || ''
    };
  });
}

// 제목+저자/ISBN 기준으로 두 소스를 합친다. 카카오 결과가 우선이며,
// 카카오에 비어 있는 칸(표지·분류·줄거리·출판사)만 Google 값으로 채운다.
function merge(primary, secondary) {
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const keyOf = (b) => (b.isbn ? 'i:' + b.isbn : 't:' + norm(b.title) + '|' + norm(b.author));

  const out = [];
  const index = {};

  primary.forEach((b) => {
    const k = keyOf(b);
    if (k in index) return;
    index[k] = out.length;
    out.push(b);
  });

  secondary.forEach((b) => {
    const k = keyOf(b);
    if (k in index) {
      const cur = out[index[k]];
      if (!cur.cover && b.cover) cur.cover = b.cover;
      if (!cur.genre && b.genre) cur.genre = b.genre;
      if (!cur.description && b.description) cur.description = b.description;
      if (!cur.publisher && b.publisher) cur.publisher = b.publisher;
      if (!cur.publishedAt && b.publishedAt) cur.publishedAt = b.publishedAt;
      return;
    }
    // 카카오에 없던 책은 뒤에 덧붙인다 (외서 등)
    index[k] = out.length;
    out.push(b);
  });

  return out;
}

// k는 요청별 카카오 REST 키(환경변수보다 우선). 없으면 서버 환경변수를 쓴다.
export async function searchBooks(q, k) {
  if (!q || !q.trim()) return [];
  const query = q.trim();

  const kakao = await searchKakao(query, k);

  // 카카오가 실패했으면 Google만으로라도 결과를 낸다.
  if (kakao && kakao.error) {
    const fallback = await searchGoogle(query).catch(() => []);
    if (fallback.length) return fallback;
    return { error: kakao.error };
  }

  // 표지나 줄거리가 빠진 책이 있을 때만 Google을 보조로 부른다 (호출량·지연 절약).
  // 장르는 카카오 결과에서 추정해 채우므로 그것만으로는 부르지 않는다.
  const needsHelp = kakao.length === 0 || kakao.some((b) => !b.cover || !b.description);
  if (!needsHelp) return kakao;

  const google = await searchGoogle(query).catch(() => []);
  return merge(kakao, google);
}
