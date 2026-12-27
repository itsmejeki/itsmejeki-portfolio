// Builds the site into dist/: copies the page files and turns content/ into dist/content/site.json.
// Runs on Cloudflare Pages ("npm run build") every time something is saved.
const fs = require('fs'), path = require('path');
const yaml = require('js-yaml'), { marked } = require('marked');

const OUT = 'dist';
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'content'), { recursive: true });
for (const f of ['index.html', 'sio.js', 'sio.css', 'siopao.js']) fs.copyFileSync(f, path.join(OUT, f));
fs.cpSync('img', path.join(OUT, 'img'), { recursive: true });
fs.cpSync('admin', path.join(OUT, 'admin'), { recursive: true });
fs.copyFileSync(require.resolve('marked/marked.min.js'), path.join(OUT, 'admin', 'marked.min.js'));

// ---- blog posts: content/posts/*.md (front matter + Markdown)
const posts = [];
for (const f of fs.readdirSync('content/posts').filter(f => f.endsWith('.md'))) {
  const raw = fs.readFileSync(path.join('content/posts', f), 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = m ? (yaml.load(m[1]) || {}) : {};
  const body = (m ? m[2] : raw).trim() || String(meta.body || '');
  if (meta.draft === true || !meta.title) continue;
  const date = meta.date instanceof Date ? meta.date.toISOString().slice(0, 10) : String(meta.date || '');
  const words = body.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  posts.push({
    slug: f.replace(/\.md$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    title: String(meta.title), date, tag: String(meta.tag || 'bar'),
    cover: meta.cover || '', summary: String(meta.summary || ''), video: String(meta.video || ''),
    featured: meta.featured === true, minutes: Math.max(1, Math.round(words / 200)),
    html: marked.parse(body)
  });
}
posts.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

// ---- videos: paste a YouTube or TikTok link; title and thumbnail are filled in here
const ytId = u => { const m = String(u).match(/(?:youtu\.be\/|v=|shorts\/|embed\/|live\/)([\w-]{11})/); return m ? m[1] : ''; };
const ttId = u => { const m = String(u).match(/video\/(\d+)/); return m ? m[1] : ''; };
const getJSON = async u => { try { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; } };

(async () => {
  const v = read('content/videos.json');
  const youtube = [];
  for (const it of v.youtube || []) {
    const id = ytId(it.url); if (!id) continue;
    const o = it.title ? null : await getJSON('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
    youtube.push({ id, title: it.title || (o && o.title) || 'Watch on YouTube', category: it.category || 'howto', featured: !!it.featured, desc: it.desc || '', thumb: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg' });
  }
  const tiktok = [];
  fs.mkdirSync(path.join(OUT, 'img/tt'), { recursive: true });
  for (const it of v.tiktok || []) {
    let url = String(it.url || ''), id = ttId(url);
    const o = await getJSON('https://www.tiktok.com/oembed?url=' + encodeURIComponent(url));
    if (!id && o && o.embed_product_id) id = String(o.embed_product_id);
    if (!id) continue;
    let thumb = it.thumb || (fs.existsSync(path.join('img/uploads', 'tt-' + id + '.jpg')) ? 'img/uploads/tt-' + id + '.jpg' : '');
    if (!thumb && o && o.thumbnail_url) { // TikTok's picture links expire, so keep a copy with the site
      try { const r = await fetch(o.thumbnail_url, { signal: AbortSignal.timeout(8000) }); if (r.ok) { fs.writeFileSync(path.join(OUT, 'img/tt', id + '.jpg'), Buffer.from(await r.arrayBuffer())); thumb = 'img/tt/' + id + '.jpg'; } } catch {}
    }
    tiktok.push({ id, title: it.title || (o && o.title) || '', thumb, category: it.category || 'coffee' });
  }
  tiktok.sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0));
  const site = { posts, gear: read('content/gear.json'), apps: read('content/apps.json'), youtube, tiktok, cafes: v.cafes || [], built: new Date().toISOString() };
  fs.writeFileSync(path.join(OUT, 'content/site.json'), JSON.stringify(site));
  console.log(`Built: ${posts.length} posts, ${youtube.length} YouTube, ${tiktok.length} TikTok, ${site.gear.length} gear, ${site.apps.length} apps, ${site.cafes.length} cafés`);
})();
