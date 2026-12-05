#!/usr/bin/env node
// D6 Kitchens — builds the public site into dist/:
//   copies allowlisted public files, generates /insights/ pages and /feed.xml from _insights/*.md.
// Nothing outside PUBLIC is published (no Markdown sources, drafts, scripts or docs).
// Zero dependencies. Usage: node scripts/build.mjs [siteRoot]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), '..'));
const SITE = 'https://d6kitchens.com';
const SRC = path.join(ROOT, '_insights');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'insights');
// Public files/folders copied to dist/. Add new public assets here (e.g. favicon, robots.txt).
const PUBLIC = ['index.html', 'llms.txt', 'images', 'assets', 'favicon.ico', 'favicon.svg', 'robots.txt', '_headers', '_redirects'];
const MEDIA_DIRS = ['images/', 'assets/'];
const NOW = process.env.BUILD_TIME ? new Date(process.env.BUILD_TIME) : new Date();
const MIME = { '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp', '.gif':'image/gif', '.avif':'image/avif' };

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const errors = [];
const DEFAULT_OG = `${SITE}/images/og-d6kitchens.jpg`;
const ORG = { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'D6 Kitchens', url: `${SITE}/`, logo: `${SITE}/favicon.svg`, email: 'hello@d6kitchens.com', address: { '@type': 'PostalAddress', addressLocality: 'Dubai', addressCountry: 'AE' } };
const AUTHOR = { '@type': 'Person', '@id': `${SITE}/#founder`, name: 'Navvin S Bhalla', jobTitle: 'Founder', url: 'https://www.linkedin.com/in/navvyn', sameAs: ['https://www.linkedin.com/in/navvyn'], worksFor: { '@id': `${SITE}/#org` } };
const ld = obj => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...obj }).replace(/</g, '\\u003c')}</script>`;

// ---------- parse ----------
function parseFrontmatter(raw, file) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) { errors.push(`${file}: missing front matter`); return null; }
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (kv) data[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { data, body: m[2] };
}

function inline(s) {
  return esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" loading="lazy">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function markdown(md) {
  const out = []; let para = []; let list = []; let listTag = 'ul'; let table = []; let quote = [];
  const flushP = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const flushL = () => { if (list.length) out.push(`<${listTag}>${list.map(i => `<li>${inline(i)}</li>`).join('')}</${listTag}>`); list = []; };
  const flushQ = () => { if (quote.length) out.push(`<blockquote><p>${inline(quote.join(' '))}</p></blockquote>`); quote = []; };
  const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const flushT = () => {
    if (table.length) {
      const [head, , ...rows] = table;
      out.push(`<div class="table-wrap"><table><thead><tr>${cells(head).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    }
    table = [];
  };
  const flushAll = () => { flushP(); flushL(); flushQ(); flushT(); };
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^(#{2,3})\s+(.*)$/);
    const li = line.match(/^[-*]\s+(.*)$/);
    const oli = line.match(/^\d+\.\s+(.*)$/);
    const q = line.match(/^>\s?(.*)$/);
    if (/^\s*\|.*\|\s*$/.test(line)) { flushP(); flushL(); flushQ(); table.push(line); }
    else if (h) { flushAll(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (li || oli) { const tag = li ? 'ul' : 'ol'; flushP(); flushQ(); flushT(); if (list.length && listTag !== tag) flushL(); listTag = tag; list.push((li || oli)[1]); }
    else if (q) { flushP(); flushL(); flushT(); quote.push(q[1]); }
    else if (!line.trim()) { flushAll(); }
    else { flushL(); flushQ(); flushT(); para.push(line.trim()); }
  }
  flushAll();
  return out.join('\n');
}

// ---------- load & validate ----------
const posts = [];
const seen = new Map();
if (fs.existsSync(SRC)) {
  for (const f of fs.readdirSync(SRC).filter(f => f.endsWith('.md')).sort()) {
    const parsed = parseFrontmatter(fs.readFileSync(path.join(SRC, f), 'utf8'), f);
    if (!parsed) continue;
    const d = parsed.data;
    if ((d.status || 'draft') !== 'published') continue;           // drafts never ship
    for (const k of ['title', 'date', 'slug', 'description']) if (!d[k]) errors.push(`${f}: missing "${k}"`);
    if (d.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug)) errors.push(`${f}: slug must be lowercase-kebab-case`);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(d.date || '')) errors.push(`${f}: date must be ISO 8601 with timezone, e.g. 2026-10-01T09:00:00+04:00`);
    const date = new Date(d.date);
    if (isNaN(date)) continue;
    if (date > NOW) continue;                                        // scheduled: publish on a later build
    if (seen.has(d.slug)) errors.push(`${f}: duplicate slug "${d.slug}" (also in ${seen.get(d.slug)})`);
    seen.set(d.slug, f);

    let image = null;
    if (d.image) {
      if (/^https?:\/\//.test(d.image)) image = { url: d.image };
      else {
        const rel = d.image.replace(/^\/+/, '');
        if (!MEDIA_DIRS.some(m => rel.startsWith(m))) errors.push(`${f}: image must live under /${MEDIA_DIRS.join(' or /')}`);
        const abs = path.join(ROOT, rel);
        const type = MIME[path.extname(rel).toLowerCase()];
        if (!fs.existsSync(abs)) errors.push(`${f}: image not found: /${rel}`);
        else if (!type) errors.push(`${f}: unsupported image type: /${rel}`);
        else image = { url: `${SITE}/${rel}`, path: `/${rel}`, type, length: fs.statSync(abs).size };
      }
      if (image && !d.image_alt) errors.push(`${f}: image_alt is required when image is set`);
      if (image) image.alt = d.image_alt || '';
    }
    const dayTag = d.date.slice(0, 10);
    posts.push({
      ...d, date, image,
      url: `${SITE}/insights/${d.slug}/`,
      guid: d.guid || `tag:d6kitchens.com,${dayTag}:insights/${d.slug}`,
      html: markdown(parsed.body),
    });
  }
}
if (errors.length) { console.error('Insights build failed:\n  ' + errors.join('\n  ')); process.exit(1); }
posts.sort((a, b) => b.date - a.date);

// ---------- templates ----------
const displayDate = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' });

const page = ({ title, description, canonical, ogImage, main, type = 'website', published, modified, jsonld = [], author = 'D6 Kitchens' }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<link rel="alternate" type="application/rss+xml" title="D6 Kitchens Insights" href="/feed.xml">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta name="theme-color" content="#4A1942">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="author" content="${esc(author)}">
<meta name="geo.region" content="AE-DU">
<meta name="geo.placename" content="Dubai">
<meta property="og:site_name" content="D6 Kitchens">
<meta property="og:locale" content="en_AE">
<meta property="og:type" content="${type}">
${published && author !== 'D6 Kitchens' ? `<meta property="article:author" content="https://www.linkedin.com/in/navvyn">\n` : ''}${published ? `<meta property="article:published_time" content="${published}">\n<meta property="article:modified_time" content="${modified || published}">\n` : ''}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${ogImage || DEFAULT_OG}">
${jsonld.map(ld).join('\n')}
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${ogImage || DEFAULT_OG}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300;0,9..144,500;0,9..144,600;0,9..144,700;1,9..144,500&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  :root{--ink:#2A1622;--paper:#FFF8EC;--paper-dim:#FBEBD0;--turmeric:#F2A900;--chili:#C8102E;--saffron:#FF7A1A;--coriander:#2F7D32;--brinjal:#4A1942;--steel:#7A5E58;--line-on-light:rgba(26,22,19,0.12);--maxw:1160px;}
  *{box-sizing:border-box;}
  body{margin:0;background:var(--paper);color:var(--ink);font-family:'Inter',sans-serif;-webkit-font-smoothing:antialiased;font-size:16px;line-height:1.55;}
  h1,h2,h3{font-family:'Fraunces',serif;font-weight:600;letter-spacing:-0.01em;margin:0;}
  a{color:inherit;} img{max-width:100%;display:block;height:auto;}
  ::selection{background:var(--turmeric);color:var(--ink);}
  a:focus-visible{outline:2px solid var(--turmeric);outline-offset:3px;}
  .wrap{max-width:var(--maxw);margin:0 auto;padding:0 32px;}
  header.nav{position:sticky;top:0;z-index:50;background:rgba(255,248,236,0.95);backdrop-filter:blur(8px);}
  header.nav::after{content:"";display:block;height:4px;background:linear-gradient(90deg,#C8102E 0 12.5%,#A4135C 12.5% 25%,#F26B1D 25% 37.5%,#F2A900 37.5% 50%,#6FA21C 50% 62.5%,#2F7D32 62.5% 75%,#2E4BB5 75% 87.5%,#4A1942 87.5% 100%);}
  .nav-inner{max-width:var(--maxw);margin:0 auto;padding:0 32px;height:64px;display:flex;align-items:center;justify-content:space-between;}
  .brandmark{display:flex;align-items:center;gap:10px;font-family:'Fraunces',serif;font-weight:600;font-size:20px;text-decoration:none;}
  .brandmark .dot{width:8px;height:8px;border-radius:50%;background:var(--turmeric);}
  nav.links{display:flex;gap:32px;font-size:14px;}
  nav.links a{text-decoration:none;color:var(--steel);transition:color .2s;}
  nav.links a:hover,nav.links a[aria-current]{color:var(--ink);}
  @media(max-width:760px){nav.links{display:none;}}
  .nav-cta{font-family:'IBM Plex Mono',monospace;font-size:12px;letter-spacing:.05em;color:#fff;background:var(--chili);padding:8px 14px;border-radius:2px;text-decoration:none;white-space:nowrap;}
  main{padding:88px 0 120px;}
  .intro h1{font-size:clamp(36px,5vw,56px);line-height:1.05;}
  .intro p{color:var(--steel);max-width:52ch;margin:16px 0 0;font-size:17px;}
  .list{list-style:none;margin:56px 0 0;padding:0;border-top:1px solid var(--line-on-light);}
  .list li{border-bottom:1px solid var(--line-on-light);}
  .list a{display:grid;grid-template-columns:180px 1fr;gap:32px;padding:32px 0;text-decoration:none;}
  .list a:hover h2{color:var(--turmeric);}
  .list time{font-family:'IBM Plex Mono',monospace;font-size:13px;color:var(--steel);padding-top:6px;}
  .list h2{font-size:26px;line-height:1.2;transition:color .2s;}
  .list p{margin:8px 0 0;color:var(--steel);max-width:60ch;}
  .empty{margin-top:56px;padding:40px 0;border-top:1px solid var(--line-on-light);color:var(--steel);}
  article{max-width:720px;}
  article .meta{font-family:'IBM Plex Mono',monospace;font-size:13px;color:var(--steel);margin-bottom:20px;display:block;}
  article h1{font-size:clamp(34px,5vw,52px);line-height:1.08;}
  article .lede{font-size:19px;color:var(--steel);margin:20px 0 0;}
  article figure{margin:40px 0 0;} article figure img{width:100%;border-radius:2px;}
  .body{margin-top:40px;font-size:17px;line-height:1.7;}
  .body h2{font-size:28px;margin:44px 0 12px;} .body h3{font-size:21px;margin:32px 0 8px;}
  .body p,.body ul{margin:0 0 20px;} .body a{text-decoration-color:var(--turmeric);text-underline-offset:3px;}
  .body ol{margin:0 0 20px;padding-left:22px;} .body li{margin-bottom:8px;}
  .body blockquote{margin:32px 0;padding:4px 0 4px 24px;border-left:3px solid var(--turmeric);font-family:'Fraunces',serif;font-size:22px;line-height:1.4;}
  .body blockquote p{margin:0;}
  .table-wrap{overflow-x:auto;margin:8px 0 28px;border-top:2px solid var(--ink);}
  .body table{width:100%;border-collapse:collapse;font-size:14px;line-height:1.5;min-width:620px;}
  .body th{font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.06em;text-transform:uppercase;text-align:left;color:var(--steel);font-weight:500;padding:12px 14px 10px 0;border-bottom:1px solid var(--line-on-light);}
  .body td{padding:12px 14px 12px 0;border-bottom:1px solid var(--line-on-light);vertical-align:top;}
  .body td:first-child{font-weight:600;}
  .body tbody tr:hover td{background:var(--paper-dim);}
  .back{display:inline-block;margin-top:56px;font-family:'IBM Plex Mono',monospace;font-size:13px;color:var(--steel);text-decoration:none;}
  .back:hover{color:var(--ink);}
  footer{border-top:1px solid var(--line-on-light);padding:32px 0;}
  footer .wrap{display:flex;justify-content:space-between;flex-wrap:wrap;gap:16px;font-size:13px;color:var(--steel);}
  footer a{text-decoration:none;} footer a:hover{color:var(--ink);}
  @media(max-width:700px){.wrap,.nav-inner{padding:0 20px;} main{padding:56px 0 88px;} .list a{grid-template-columns:1fr;gap:8px;}}
</style>
</head>
<body>
<header class="nav">
  <div class="nav-inner">
    <a href="/" class="brandmark"><span class="dot"></span>D6 Kitchens</a>
    <nav class="links">
      <a href="/#ethos">The Kitchen</a>
      <a href="/#brands">Brands</a>
      <a href="/#sourcing">Sourcing</a>
      <a href="/#process">How It Works</a>
      <a href="/#build">Build With Us</a>
      <a href="/insights/" aria-current="page">Insights</a>
    </nav>
    <a href="/#contact" class="nav-cta">PARTNER WITH US</a>
  </div>
</header>
<main><div class="wrap">
${main}
</div></main>
<footer><div class="wrap"><span>D6 Kitchens</span><span><a href="/insights/">Insights</a> &nbsp; <a href="/feed.xml">RSS</a> &nbsp; <a href="mailto:hello@d6kitchens.com">hello@d6kitchens.com</a></span></div></footer>
</body>
</html>
`;

const indexMain = `<div class="intro">
  <h1>Insights</h1>
  <p>Perspectives on food, hospitality and kitchen operations, plus announcements and milestones from D6 Kitchens.</p>
</div>
${posts.length ? `<ul class="list">
${posts.map(p => `  <li><a href="/insights/${p.slug}/"><time datetime="${p.date.toISOString()}">${displayDate(p.date)}</time><div><h2>${esc(p.title)}</h2><p>${esc(p.description)}</p></div></a></li>`).join('\n')}
</ul>` : `<p class="empty">No insights have been published yet. Follow the <a href="/feed.xml">RSS feed</a> to hear about the first one.</p>`}`;

// ---------- fresh dist/ with public files only ----------
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const item of PUBLIC) {
  const src = path.join(ROOT, item);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(DIST, item), { recursive: true });
}
if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('Build failed: index.html missing'); process.exit(1); }
fs.writeFileSync(path.join(OUT, 'index.html'), page({
  title: 'Insights — D6 Kitchens',
  description: 'Perspectives on food, hospitality and kitchen operations, plus announcements and milestones from D6 Kitchens.',
  canonical: `${SITE}/insights/`, main: indexMain,
  jsonld: [
    { '@type': 'Blog', '@id': `${SITE}/insights/#blog`, name: 'D6 Kitchens Insights', url: `${SITE}/insights/`, publisher: ORG,
      blogPost: posts.map(p => ({ '@type': 'BlogPosting', headline: p.title, url: p.url, datePublished: p.date.toISOString() })) },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
      { '@type': 'ListItem', position: 2, name: 'Insights', item: `${SITE}/insights/` } ] },
  ],
}));
for (const p of posts) {
  fs.mkdirSync(path.join(OUT, p.slug), { recursive: true });
  fs.writeFileSync(path.join(OUT, p.slug, 'index.html'), page({
    title: `${p.title} — D6 Kitchens`, description: p.description, canonical: p.url, ogImage: p.image?.url,
    type: 'article', author: 'Navvin S Bhalla', published: p.date.toISOString(), modified: p.updated ? new Date(p.updated).toISOString() : undefined,
    jsonld: [
      { '@type': 'Article', '@id': `${p.url}#article`, headline: p.title, description: p.description, url: p.url,
        mainEntityOfPage: p.url, image: p.image?.url || DEFAULT_OG, inLanguage: 'en',
        datePublished: p.date.toISOString(), dateModified: p.updated ? new Date(p.updated).toISOString() : p.date.toISOString(),
        author: AUTHOR, publisher: ORG, isPartOf: { '@id': `${SITE}/insights/#blog` } },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Insights', item: `${SITE}/insights/` },
        { '@type': 'ListItem', position: 3, name: p.title, item: p.url } ] },
    ],
    main: `<article>
  <p class="meta"><time datetime="${p.date.toISOString()}">${displayDate(p.date)}</time> &nbsp;·&nbsp; By <a rel="author noopener" href="https://www.linkedin.com/in/navvyn" target="_blank">Navvin S Bhalla</a>, Founder</p>
  <h1>${esc(p.title)}</h1>
  <p class="lede">${esc(p.description)}</p>
  ${p.image ? `<figure><img src="${p.image.path || p.image.url}" alt="${esc(p.image.alt)}"></figure>` : ''}
  <div class="body">
${p.html}
  </div>
  <a class="back" href="/insights/">All insights</a>
</article>`,
  }));
}

// ---------- feed ----------
const item = p => `    <item>
      <title>${esc(p.title)}</title>
      <link>${p.url}</link>
      <guid isPermaLink="${p.guid === p.url}">${esc(p.guid)}</guid>
      <pubDate>${p.date.toUTCString()}</pubDate>
      <dc:creator>Navvin S Bhalla</dc:creator>
      <description>${esc(p.description)}</description>
      <content:encoded><![CDATA[${(p.image ? `<p><img src="${p.image.url}" alt="${esc(p.image.alt)}"></p>\n` : '') + p.html.replace(/src="\//g, `src="${SITE}/`).replace(/href="\//g, `href="${SITE}/`).replace(/]]>/g, ']]]]><![CDATA[>')}]]></content:encoded>
${p.image?.length ? `      <enclosure url="${p.image.url}" length="${p.image.length}" type="${p.image.type}"/>\n` : ''}${p.image ? `      <media:content url="${p.image.url}" medium="image"${p.image.type ? ` type="${p.image.type}"` : ''}/>\n` : ''}    </item>`;

const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>D6 Kitchens — Insights</title>
    <link>${SITE}/insights/</link>
    <description>Perspectives on food, hospitality and kitchen operations, plus announcements and milestones from D6 Kitchens.</description>
    <language>en-ae</language>
    <copyright>© ${NOW.getFullYear()} D6 Kitchens</copyright>
    <image><url>${SITE}/images/og-d6kitchens.jpg</url><title>D6 Kitchens — Insights</title><link>${SITE}/insights/</link></image>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
${posts.length ? `    <lastBuildDate>${posts[0].date.toUTCString()}</lastBuildDate>\n` : ''}${posts.map(item).join('\n')}${posts.length ? '\n' : ''}  </channel>
</rss>
`;
fs.writeFileSync(path.join(DIST, 'feed.xml'), feed);

// ---------- sitemap + robots ----------
const lastmod = d => d.toISOString().slice(0, 10);
const urls = [
  { loc: `${SITE}/`, lastmod: lastmod(NOW), priority: '1.0' },
  { loc: `${SITE}/insights/`, lastmod: lastmod(posts[0]?.date || NOW), priority: '0.8' },
  ...posts.map(p => ({ loc: p.url, lastmod: lastmod(p.updated ? new Date(p.updated) : p.date), priority: '0.7', image: p.image?.url })),
];
fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map(u => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod><priority>${u.priority}</priority>${u.image ? `<image:image><image:loc>${u.image}</image:loc></image:image>` : ''}</url>`).join('\n')}
</urlset>
`);
fs.writeFileSync(path.join(DIST, 'robots.txt'), `# D6 Kitchens — search engines and AI assistants are welcome.
User-agent: *
Allow: /

# AI search / answer engines (GEO)
User-agent: GPTBot
Allow: /
User-agent: OAI-SearchBot
Allow: /
User-agent: ChatGPT-User
Allow: /
User-agent: ClaudeBot
Allow: /
User-agent: Claude-SearchBot
Allow: /
User-agent: PerplexityBot
Allow: /
User-agent: Google-Extended
Allow: /
User-agent: Applebot-Extended
Allow: /

Sitemap: ${SITE}/sitemap.xml
`);
// llms.txt: append the live list of insights to the hand-written summary
const llmsPath = path.join(DIST, 'llms.txt');
if (fs.existsSync(llmsPath)) fs.appendFileSync(llmsPath, `\n## Insights\n\n${posts.map(p => `- [${p.title}](${p.url}): ${p.description}`).join('\n')}\n`);
console.log(`Built dist/ with ${posts.length} published insight(s) → /insights/, /feed.xml, /sitemap.xml, /robots.txt, /llms.txt`);
