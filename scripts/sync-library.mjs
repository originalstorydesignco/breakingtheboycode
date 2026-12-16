// Pulls the Breaking the Boy Code Library database from Notion and writes library/data.json.
// Runs in GitHub Actions (see .github/workflows/sync-library.yml). Needs Node 18+.
//
// Environment variables (stored as GitHub Secrets):
//   NOTION_TOKEN        — the internal integration secret from notion.so/my-integrations
//   NOTION_DATABASE_ID  — the 32-character ID in the database's URL

import { readFile, writeFile } from 'node:fs/promises';

// Property names exactly as they appear in Notion. Change these if you rename a property.
const PROPS = {
	title: 'Title',
	type: 'Type',
	year: 'Year',
	rating: 'Rating',
	consumed: 'Consumed',
	cover: 'Cover',
};

const OUTPUT = new URL('../library/data.json', import.meta.url);
const TOKEN = process.env.NOTION_TOKEN;
const DATABASE_ID = (process.env.NOTION_DATABASE_ID || '').replace(/-/g, '');

if (!TOKEN || !DATABASE_ID) {
	console.error('Missing NOTION_TOKEN or NOTION_DATABASE_ID.');
	process.exit(1);
}

async function queryAll() {
	const pages = [];
	let cursor;
	do {
		const res = await fetch(`https://api.notion.com/v1/databases/${DATABASE_ID}/query`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${TOKEN}`,
				'Notion-Version': '2022-06-28',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
		});
		if (!res.ok) {
			console.error(`Notion returned ${res.status}: ${await res.text()}`);
			process.exit(1);
		}
		const data = await res.json();
		pages.push(...data.results);
		cursor = data.has_more ? data.next_cursor : undefined;
	} while (cursor);
	return pages;
}

function text(prop) {
	if (!prop) return '';
	const parts = prop.title || prop.rich_text || [];
	return parts.map((p) => p.plain_text).join('').trim();
}

function coverUrl(page) {
	const files = page.properties[PROPS.cover]?.files || [];
	const f = files[0];
	if (f?.type === 'external') return f.external.url;
	if (f?.type === 'file') {
		// Files uploaded to Notion get links that expire after about an hour, so they'd break on the site.
		console.warn(`"${text(page.properties[PROPS.title])}": Cover is an uploaded file. Use an image address instead.`);
	}
	if (page.cover?.type === 'external') return page.cover.external.url;
	return '';
}

function toItem(page) {
	const p = page.properties;
	const title = text(p[PROPS.title]);
	if (!title) return null;
	const ratingName = p[PROPS.rating]?.select?.name || '';
	const consumed = p[PROPS.consumed]?.date?.start || '';
	return {
		title,
		type: (p[PROPS.type]?.select?.name || '').replace(/^(Series|Shows)$/, 'Show'),
		year: p[PROPS.year]?.number || null,
		rating: (ratingName.match(/★/g) || []).length || null,
		consumed: consumed.slice(0, 10),
		consumedYear: consumed ? Number(consumed.slice(0, 4)) : null,
		cover: coverUrl(page),
	};
}

const items = (await queryAll())
	.map(toItem)
	.filter(Boolean)
	.sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title));

const next = JSON.stringify({ items }, null, '\t') + '\n';
const current = await readFile(OUTPUT, 'utf8').catch(() => '');

if (next === current) {
	console.log(`No changes (${items.length} titles).`);
} else {
	await writeFile(OUTPUT, next);
	console.log(`Wrote ${items.length} titles to library/data.json.`);
}
