// Jeki's post builder API (Cloudflare Pages Function), under /api/admin/*.
// Cloudflare Access locks this path. Every request is checked again here: it must carry a valid
// Access sign-in token for ADMIN_EMAIL. Saves go to GitHub, which rebuilds the site.
// Settings (Pages project → Settings → Variables and secrets):
//   GITHUB_TOKEN  (secret)  fine-grained token, only this repo, Contents: read and write
//   ACCESS_TEAM             the Zero Trust team name (the part before .cloudflareaccess.com)
//   ACCESS_AUD              the Application Audience (AUD) tag of the /admin Access app
//   ADMIN_EMAIL             the one email address allowed in
const OWNER = 'itsmejeki', REPO = 'itsmejeki-portfolio', BRANCH = 'main';
const ALLOWED = /^(content\/posts\/[a-z0-9][a-z0-9-]{0,80}\.md|content\/(videos|gear|apps)\.json|img\/uploads\/[a-z0-9][a-z0-9-]{0,80}\.(jpg|jpeg|png|webp))$/;

const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const b64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
const utf8b64 = t => { const b = new TextEncoder().encode(t); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
let certs = null, certsAt = 0;

async function signedIn(request, env) {
  try {
    const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!jwt || !env.ACCESS_TEAM || !env.ACCESS_AUD || !env.ADMIN_EMAIL) return null;
    const [h, p, sig] = jwt.split('.');
    const head = JSON.parse(new TextDecoder().decode(b64url(h)));
    const body = JSON.parse(new TextDecoder().decode(b64url(p)));
    if (!certs || Date.now() - certsAt > 3600e3) {
      certs = await (await fetch(`https://${env.ACCESS_TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`)).json();
      certsAt = Date.now();
    }
    const jwk = (certs.keys || []).find(k => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(sig), new TextEncoder().encode(h + '.' + p))) return null;
    if (![].concat(body.aud).includes(env.ACCESS_AUD)) return null;
    if (!body.exp || body.exp * 1000 < Date.now()) return null;
    if (String(body.email || '').toLowerCase() !== String(env.ADMIN_EMAIL).toLowerCase()) return null;
    return body.email;
  } catch { return null; }
}

const gh = (env, path, opt = {}) => fetch(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
  ...opt,
  headers: { authorization: 'Bearer ' + env.GITHUB_TOKEN, accept: 'application/vnd.github+json', 'user-agent': 'itsmejeki-admin', 'x-github-api-version': '2022-11-28', ...(opt.headers || {}) }
});
const raw = async (env, path) => { const r = await gh(env, `/contents/${path}?ref=${BRANCH}`, { headers: { accept: 'application/vnd.github.raw+json' } }); return r.ok ? r.text() : null; };
const meta = async (env, path) => { const r = await gh(env, `/contents/${path}?ref=${BRANCH}`); return r.ok ? r.json() : null; };
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, '')), c => c.charCodeAt(0)));

export async function onRequest({ request, env, params }) {
  const who = await signedIn(request, env);
  if (!who) return json({ error: 'Not signed in' }, 401);
  if (!env.GITHUB_TOKEN) return json({ error: 'GITHUB_TOKEN is not set in Cloudflare' }, 500);
  const route = [].concat(params.path || []).join('/');

  if (request.method === 'GET' && route === 'me') return json({ ok: true });
  if (request.method === 'GET' && route === 'check') {
    const r = await gh(env, '');
    const d = await r.json().catch(() => ({}));
    return json({ github: r.status, message: d.message || null, permissions: d.permissions || null, tokenLength: String(env.GITHUB_TOKEN).length, tokenStart: String(env.GITHUB_TOKEN).slice(0, 11) });
  }

  if (request.method === 'GET' && route === 'content') {
    const list = await gh(env, `/contents/content/posts?ref=${BRANCH}`);
    const files = list.ok ? (await list.json()).filter(f => f.type === 'file' && f.name.endsWith('.md')) : [];
    const posts = await Promise.all(files.map(async f => ({ path: f.path, sha: f.sha, raw: await raw(env, f.path) })));
    const out = { posts };
    for (const k of ['videos', 'gear', 'apps']) {
      const m = await meta(env, `content/${k}.json`);
      out[k] = m ? { sha: m.sha, data: JSON.parse(unb64(m.content)) } : { sha: null, data: k === 'videos' ? { youtube: [], tiktok: [], cafes: [] } : [] };
    }
    return json(out);
  }

  if (route === 'file' && (request.method === 'PUT' || request.method === 'DELETE')) {
    const b = await request.json().catch(() => ({}));
    if (!ALLOWED.test(String(b.path || ''))) return json({ error: 'That file can’t be changed from here' }, 400);
    const message = String(b.message || 'Update from post builder').slice(0, 120);
    if (request.method === 'DELETE') {
      const r = await gh(env, `/contents/${b.path}`, { method: 'DELETE', body: JSON.stringify({ message, sha: b.sha, branch: BRANCH }) });
      return r.ok ? json({ ok: true }) : json({ error: 'GitHub said ' + r.status }, r.status === 409 ? 409 : 500);
    }
    const content = typeof b.text === 'string' ? utf8b64(b.text) : String(b.base64 || '');
    if (!content || content.length > 9e6) return json({ error: 'Nothing to save, or the file is too big' }, 400);
    const r = await gh(env, `/contents/${b.path}`, { method: 'PUT', body: JSON.stringify({ message, content, branch: BRANCH, ...(b.sha ? { sha: b.sha } : {}) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: r.status === 409 || r.status === 422 ? 'This changed somewhere else. Reload the builder and try again.' : 'GitHub said ' + r.status + ': ' + (d.message || '') }, r.status === 409 || r.status === 422 ? 409 : 500);
    return json({ ok: true, sha: d.content && d.content.sha, path: b.path });
  }
  return json({ error: 'Not found' }, 404);
}
