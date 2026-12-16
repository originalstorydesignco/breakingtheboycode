// Looks up each film and series in the Notion library on TMDB, then:
//   • fills in Cover with the poster's JPEG address (if Cover is empty)
//   • changes Type from Film to Short Film when TMDB's runtime is 40 minutes or less
//
// Runs in GitHub Actions (see .github/workflows/enrich-library.yml).
// With APPLY unset it only writes a report of what it would change. Set APPLY=true to update Notion.
//
// Environment variables (GitHub Secrets):
//   NOTION_TOKEN, NOTION_DATABASE_ID — same as the sync
//   TMDB_TOKEN — the "API Read Access Token" from themoviedb.org/settings/api

import { appendFile } from 'node:fs/promises';

const PROPS = { title: 'Title', type: 'Type', year: 'Year', cover: 'Cover' };
const SHORT_MAX_MINUTES = 40;

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DATABASE_ID = (process.env.NOTION_DATABASE_ID || '').replace(/-/g, '');
const TMDB_TOKEN = process.env.TMDB_TOKEN;
const APPLY = process.env.APPLY === 'true';
const SUMMARY = process.env.GITHUB_STEP_SUMMARY;

if (!NOTION_TOKEN || !DATABASE_ID || !TMDB_TOKEN) {
	console.error('Missing NOTION_TOKEN, NOTION_DATABASE_ID or TMDB_TOKEN.');
	process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function notion(path, method = 'GET', body) {
	for (let attempt = 0; attempt < 4; attempt++) {
		const res = await fetch(`https://api.notion.com/v1/${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${NOTION_TOKEN}`,
				'Notion-Version': '2022-06-28',
				'Content-Type': 'application/json',
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
		if (!res.ok) throw new Error(`Notion ${res.status}: ${await res.text()}`);
		await sleep(350); // stay under Notion's ~3 requests/second
		return res.json();
	}
	throw new Error('Notion kept rate-limiting.');
}

async function tmdb(path, params = {}) {
	const url = new URL(`https://api.themoviedb.org/3/${path}`);
	for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
	const res = await fetch(url, { headers: { Authorization: `Bearer ${TMDB_TOKEN}`, accept: 'application/json' } });
	if (res.status === 429) { await sleep(2000); return tmdb(path, params); }
	if (!res.ok) throw new Error(`TMDB ${res.status}: ${await res.text()}`);
	return res.json();
}

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const cleanTitle = (t) => t.replace(/\s*\([^)]*[^\x00-\x7F][^)]*\)\s*/g, ' ').trim(); // "Dìdi (弟弟)" → "Dìdi"

function pick(results, title, year, dateKey, titleKeys) {
	if (!results?.length) return null;
	const want = norm(title);
	const yr = (r) => Number((r[dateKey] || '').slice(0, 4)) || null;
	const titleMatch = (r) => titleKeys.some((k) => r[k] && norm(r[k]) === want);
	const near = (r) => !year || !yr(r) || Math.abs(yr(r) - year) <= 1;
	return (
		results.find((r) => titleMatch(r) && yr(r) === year) ||
		results.find((r) => titleMatch(r) && near(r)) ||
		(year ? results.find((r) => yr(r) === year) : null) ||
		null
	);
}

async function findMovie(title, year) {
	const q = cleanTitle(title);
	for (const params of [{ primary_release_year: year }, { year }, {}]) {
		const { results } = await tmdb('search/movie', { query: q, include_adult: 'false', ...params });
		const hit = pick(results, q, year, 'release_date', ['title', 'original_title']);
		if (hit) return tmdb(`movie/${hit.id}`);
	}
	return null;
}

async function findSeries(title, year) {
	const q = cleanTitle(title);
	for (const params of [{ first_air_date_year: year }, {}]) {
		const { results } = await tmdb('search/tv', { query: q, ...params });
		const hit = pick(results, q, year, 'first_air_date', ['name', 'original_name']);
		if (hit) return tmdb(`tv/${hit.id}`);
	}
	return null;
}

async function allEntries() {
	const pages = [];
	let cursor;
	do {
		const data = await notion(`databases/${DATABASE_ID}/query`, 'POST', {
			page_size: 100,
			filter: { or: ['Film', 'Short Film', 'Series'].map((name) => ({ property: PROPS.type, select: { equals: name } })) },
			...(cursor ? { start_cursor: cursor } : {}),
		});
		pages.push(...data.results);
		cursor = data.has_more ? data.next_cursor : undefined;
	} while (cursor);
	return pages;
}

const text = (p) => (p?.title || p?.rich_text || []).map((t) => t.plain_text).join('').trim();
const md = (s) => String(s ?? '').replace(/\|/g, '\\|');

const report = [];
const counts = { covers: 0, shorts: 0, notFound: 0, checks: 0 };

for (const page of await allEntries()) {
	const p = page.properties;
	const title = text(p[PROPS.title]);
	const type = p[PROPS.type]?.select?.name;
	const year = p[PROPS.year]?.number || null;
	const hasCover = (p[PROPS.cover]?.files || []).length > 0;
	if (!title) continue;

	let match = null;
	try {
		match = type === 'Series' ? await findSeries(title, year) : await findMovie(title, year);
	} catch (e) {
		report.push([title, year, type, '—', '', 'Lookup error: ' + e.message.slice(0, 80)]);
		continue;
	}

	if (!match) {
		counts.notFound++;
		report.push([title, year, type, '—', '', 'Not found on TMDB']);
		continue;
	}

	const runtime = type === 'Series' ? null : match.runtime || null;
	const poster = match.poster_path ? `https://image.tmdb.org/t/p/w780${match.poster_path}` : '';
	const matchYear = (match.release_date || match.first_air_date || '').slice(0, 4);
	const matchName = match.title || match.name;
	const changes = {};
	const notes = [];

	if (!hasCover && poster) {
		changes[PROPS.cover] = { files: [{ type: 'external', name: 'poster.jpg', external: { url: poster } }] };
		counts.covers++;
		notes.push('cover');
	} else if (!hasCover) {
		notes.push('no poster on TMDB');
	}

	if (type === 'Film' && runtime && runtime <= SHORT_MAX_MINUTES) {
		changes[PROPS.type] = { select: { name: 'Short Film' } };
		counts.shorts++;
		notes.push('→ Short Film');
	} else if (type === 'Short Film' && runtime > SHORT_MAX_MINUTES) {
		counts.checks++;
		notes.push(`check: tagged short but ${runtime} min`);
	} else if (type === 'Film' && !runtime) {
		notes.push('no runtime on TMDB');
	}

	if (norm(matchName) !== norm(cleanTitle(title)) || (year && matchYear && Math.abs(Number(matchYear) - year) > 0)) {
		counts.checks++;
		notes.push(`check match: “${matchName}” (${matchYear})`);
	}

	report.push([title, year, type, runtime ? `${runtime} min` : '', poster ? `[poster](${poster})` : '', notes.join('; ')]);

	if (APPLY && Object.keys(changes).length) {
		await notion(`pages/${page.id}`, 'PATCH', { properties: changes });
	}
}

const heading = APPLY ? 'Library enrichment — applied' : 'Library enrichment — preview (nothing changed in Notion)';
const summary = [
	`## ${heading}`,
	'',
	`- Covers ${APPLY ? 'added' : 'to add'}: **${counts.covers}**`,
	`- Films ${APPLY ? 'retagged' : 'to retag'} as Short Film: **${counts.shorts}**`,
	`- Not found on TMDB: **${counts.notFound}**`,
	`- Worth a second look: **${counts.checks}**`,
	'',
	'| Title | Year | Type | Runtime | Poster | Notes |',
	'|---|---|---|---|---|---|',
	...report.map((r) => '| ' + r.map(md).join(' | ') + ' |'),
	'',
].join('\n');

console.log(summary.split('\n').slice(0, 8).join('\n'));
if (SUMMARY) await appendFile(SUMMARY, summary);
