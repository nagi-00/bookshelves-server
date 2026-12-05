import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';
import { Client } from '@notionhq/client';
import { searchBooks } from './lib/books.js';

const app = express();
app.use(cors());
app.use(express.json());

// 1. 노션 데이터베이스 목록 조회
app.post('/api/notion/databases', async (req, res) => {
    try {
        const notion = new Client({ auth: req.body.token });
        const response = await notion.search({ filter: { value: 'database', property: 'object' } });
        res.json(response.results.map(db => ({ id: db.id, title: db.title[0]?.plain_text || 'Untitled' })));
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2. 책 검색 (카카오 책 검색 API — 알라딘 OpenAPI 종료 대응)
//    키 우선순위: X-Kakao-Key 헤더 > ?k= 쿼리 > 서버 환경변수 KAKAO_REST_KEY
const SEARCH_ERRORS = {
    no_key: [500, '카카오 키가 설정되지 않았습니다. API KEY에서 카카오 REST API 키를 입력해 주세요.'],
    key_rejected: [500, '카카오 키가 거부되었습니다. API KEY가 올바른지 확인해 주세요.'],
    rate_limited: [429, '검색 요청이 몰렸습니다. 잠시 후 다시 시도해 주세요.'],
    upstream_failed: [502, '카카오 검색 서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.'],
    parse_failed: [502, '검색 결과를 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.']
};

app.get('/api/search', async (req, res) => {
    const q = req.query.q;
    const kakaoKey = String(req.headers['x-kakao-key'] || req.query.k || '').trim();
    if (!q || !String(q).trim()) return res.json([]);
    try {
        const result = await searchBooks(String(q), kakaoKey);
        if (result && result.error) {
            const [code, message] = SEARCH_ERRORS[result.error] || [502, '검색에 실패했습니다. 잠시 후 다시 시도해 주세요.'];
            return res.status(code).json({ error: message, code: result.error });
        }
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.json(result);
    } catch (e) {
        res.status(502).json({ error: 'Search failed' });
    }
});

// 3. 표지 이미지 프록시 — 카카오 CDN은 CORS 헤더를 주지 않아서
//    북카드를 PNG로 내보낼 때(html-to-image) 캔버스가 오염된다. 이 경로를 거치면 해결된다.
const IMAGE_HOSTS = /(^|\.)(kakaocdn\.net|daumcdn\.net|aladin\.co\.kr)$/i;
app.get('/api/img', async (req, res) => {
    const raw = String(req.query.url || '');
    if (!raw) return res.status(400).end('no url');
    let target;
    try { target = new URL(raw); } catch { return res.status(400).end('bad url'); }
    if (!/^https?:$/.test(target.protocol) || !IMAGE_HOSTS.test(target.hostname)) {
        return res.status(403).end('host not allowed');
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
        const r = await fetch(target.toString(), { signal: ac.signal });
        if (!r.ok) return res.status(502).end('img fetch failed ' + r.status);
        const type = r.headers.get('content-type') || '';
        if (!/^image\//i.test(type)) return res.status(415).end('not an image');
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 10 * 1024 * 1024) return res.status(413).end('too large');
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (e) {
        res.status(502).end('img failed');
    } finally {
        clearTimeout(timer);
    }
});

app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        search: 'kakao',
        kakaoKeyConfigured: !!(process.env.KAKAO_REST_KEY || process.env.KAKAO_REST_API_KEY || process.env.KAKAO_API_KEY),
        googleBooksKeyConfigured: !!process.env.GOOGLE_BOOKS_KEY
    });
});

// 4. 노션 저장 (아이콘, 파일 속성 추가 및 본문 중복 제거)
app.post('/api/notion/save', async (req, res) => {
    const { token, db, title, author, cover, description, publisher, genre, toc } = req.body;
    const notion = new Client({ auth: token });
    try {
        const children = [];
        // 본문에는 줄거리 대신 목차 콜아웃만 삽입하여 중복 방지
        if (toc && toc.trim() !== "") {
            children.push({
                object: 'block',
                type: 'callout',
                callout: {
                    rich_text: [{ text: { content: "목차\n" + toc.substring(0, 1500) } }],
                    icon: { emoji: "📖" },
                    color: "gray_background"
                }
            });
        }

        await notion.pages.create({
            parent: { database_id: db },
            // 페이지 아이콘에 책 표지 설정
            icon: { type: "external", external: { url: cover } },
            // 페이지 상단 커버 배경 설정
            cover: { type: "external", external: { url: cover } },
            properties: {
                "title": { title: [{ text: { content: title } }] },
                "Author": { rich_text: [{ text: { content: author } }] },
                "Sum": { rich_text: [{ text: { content: description || "" } }] },
                "Publisher": { rich_text: [{ text: { content: publisher || "" } }] },
                "Genre": { rich_text: [{ text: { content: genre || "" } }] },
                // Cover 속성(파일과 미디어)에 이미지 등록
                "Cover": { files: [{ name: "표지", type: "external", external: { url: cover } }] }
            },
            children: children.length > 0 ? children : undefined
        });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
