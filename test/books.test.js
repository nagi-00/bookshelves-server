import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { searchBooks, upscaleKakaoCover, pickIsbn13 } from '../lib/books.js';

const KAKAO_DOC = {
  title: '<b>채식주의자</b>',
  contents: '&lt;p&gt;채식만 고집하는 여자의 이야기. 한국소설.&lt;/p&gt;',
  url: 'https://search.daum.net/search?w=bookpage&bookId=1',
  isbn: '8937462788 9788937462788',
  datetime: '2007-10-30T00:00:00.000+09:00',
  authors: ['한강'],
  publisher: '창비',
  translators: ['홍길동'],
  thumbnail: 'https://search1.kakaocdn.net/thumb/R120x174.q85/?fname=http%3A%2F%2Ft1.daumcdn.net%2Flbook%2Fimage%2F1',
  status: '정상판매'
};

const GOOGLE_ITEM = {
  volumeInfo: {
    title: '채식주의자',
    authors: ['한강'],
    publisher: '창비',
    description: '<p>구글 줄거리</p>',
    publishedDate: '2007-10-30',
    imageLinks: { thumbnail: 'http://books.google.com/books/content?id=X&zoom=1' },
    industryIdentifiers: [{ type: 'ISBN_13', identifier: '9788937462788' }],
    categories: ['Fiction', 'Korean literature'],
    infoLink: 'https://books.google.com/books?id=X'
  }
};

let server;
let base;
const calls = [];

test.before(async () => {
  server = http.createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization || '' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/kakao-ok') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ documents: [KAKAO_DOC], meta: { total_count: 1, is_end: true } }));
      return;
    }
    if (url.pathname === '/kakao-empty-contents') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ documents: [{ ...KAKAO_DOC, contents: '' }], meta: { total_count: 1, is_end: true } }));
      return;
    }
    if (url.pathname === '/kakao-401') { res.statusCode = 401; res.end('{"message":"invalid key"}'); return; }
    if (url.pathname === '/google-ok') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ items: [GOOGLE_ITEM] }));
      return;
    }
    if (url.pathname === '/google-empty') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test.beforeEach(() => { calls.length = 0; });

test('maps a Kakao document to the legacy book fields', async () => {
  process.env.KAKAO_REST_KEY = 'test-key';
  process.env.KAKAO_BOOK_API_URL = base + '/kakao-ok';
  process.env.GOOGLE_BOOKS_API_URL = base + '/google-ok';

  const books = await searchBooks('채식주의자', '');

  assert.equal(books.length, 1);
  assert.equal(books[0].title, '채식주의자');
  assert.equal(books[0].author, '한강, 홍길동 옮김');
  assert.equal(books[0].cover, 'https://t1.daumcdn.net/lbook/image/1');
  assert.equal(books[0].description, '채식만 고집하는 여자의 이야기. 한국소설.');
  assert.equal(books[0].publisher, '창비');
  assert.equal(books[0].isbn, '9788937462788');
  assert.equal(books[0].publishedAt, '2007-10-30');
  assert.equal(books[0].genre, '소설'); // 카카오에 분류가 없어 제목·소개 글로 추정
  assert.equal(books[0].link, KAKAO_DOC.url);

  const kakaoCall = calls.find((c) => c.url.startsWith('/kakao-ok'));
  assert.ok(kakaoCall, 'Kakao endpoint should be called');
  assert.equal(kakaoCall.auth, 'KakaoAK test-key');
  assert.match(kakaoCall.url, /[?&]size=50/);
  // 표지·줄거리가 다 있으면 Google을 부르지 않는다 (검색마다 쿼터를 태우지 않도록)
  assert.equal(calls.filter((c) => c.url.startsWith('/google')).length, 0);
});

test('asks Google only for results missing a cover or description', async () => {
  process.env.KAKAO_REST_KEY = 'test-key';
  process.env.KAKAO_BOOK_API_URL = base + '/kakao-empty-contents';
  process.env.GOOGLE_BOOKS_API_URL = base + '/google-ok';

  const books = await searchBooks('채식주의자');
  assert.equal(books.length, 1);
  assert.ok(calls.some((c) => c.url.startsWith('/google-ok')), 'Google should be asked');
  assert.equal(books[0].description, '구글 줄거리'); // 빈 줄거리만 Google 값으로 보강
  assert.equal(books[0].genre, 'Fiction > Korean literature');
});

test('a request-scoped key overrides the environment key', async () => {
  process.env.KAKAO_REST_KEY = 'env-key';
  process.env.KAKAO_BOOK_API_URL = base + '/kakao-ok';
  process.env.GOOGLE_BOOKS_API_URL = base + '/google-ok';

  await searchBooks('채식주의자', 'request-key');
  const kakaoCall = calls.find((c) => c.url.startsWith('/kakao-ok'));
  assert.equal(kakaoCall.auth, 'KakaoAK request-key');
});

test('falls back to Google Books when the Kakao key is rejected', async () => {
  process.env.KAKAO_REST_KEY = 'bad-key';
  process.env.KAKAO_BOOK_API_URL = base + '/kakao-401';
  process.env.GOOGLE_BOOKS_API_URL = base + '/google-ok';

  const books = await searchBooks('채식주의자');
  assert.equal(books.length, 1);
  assert.equal(books[0].title, '채식주의자');
  assert.equal(books[0].cover, 'https://books.google.com/books/content?id=X&zoom=2');
  assert.equal(books[0].isbn, '9788937462788');
});

test('reports a missing key when nothing else can answer', async () => {
  delete process.env.KAKAO_REST_KEY;
  delete process.env.KAKAO_REST_API_KEY;
  delete process.env.KAKAO_API_KEY;
  process.env.GOOGLE_BOOKS_API_URL = base + '/google-empty';

  const result = await searchBooks('채식주의자');
  assert.deepEqual(result, { error: 'no_key' });
});

test('empty query returns an empty list without calling any API', async () => {
  delete process.env.GOOGLE_BOOKS_API_URL;
  assert.deepEqual(await searchBooks('  '), []);
  assert.equal(calls.length, 0);
});

test('helpers: cover upscale and ISBN13', () => {
  assert.equal(
    upscaleKakaoCover('https://search1.kakaocdn.net/thumb/R120x174.q85/?fname=https%3A%2F%2Ft1.daumcdn.net%2Fbook%2F1'),
    'https://t1.daumcdn.net/book/1'
  );
  assert.equal(upscaleKakaoCover('https://search1.kakaocdn.net/thumb/R120x174.q85/'), 'https://search1.kakaocdn.net/thumb/R120x174.q85/');
  assert.equal(pickIsbn13('8937462788 9788937462788'), '9788937462788');
  assert.equal(pickIsbn13('8937462788'), '8937462788');
  assert.equal(pickIsbn13(''), '');
});
