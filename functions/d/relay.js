/**
 * GitHub 仓库压缩包中转（EdgeOne Pages Functions）
 *
 * 路由：
 *   /d/<owner>/<repo>[/<ref>][.zip|.tar.gz]          路径形式
 *   /d?url=<完整 GitHub 链接>&token=<访问密钥>      查询形式，只接受 url 与 token
 */

const UPSTREAM = 'https://codeload.github.com';
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,255}$/;

const CACHE_TTL = 86400;
const CACHE_CONTROL = `public, max-age=${CACHE_TTL}, stale-while-revalidate=604800`;

const USAGE = {
  pattern: '/d/<owner>/<repo>[/<ref>][.zip|.tar.gz]',
  query: '/d?url=<完整 GitHub 链接>&token=<访问密钥>',
  examples: [
    '/d/facebook/react',
    '/d/facebook/react/main',
    '/d/facebook/react/v18.3.1.tar.gz',
    '/d?url=https://github.com/facebook/react/tree/main&token=<访问密钥>',
  ],
};

/** 签名有效期（秒），过期后需重新到 /d/sign 取新签名 */
const SIGN_TTL = 600;

/** 访问密钥托管在 kv-manager：/v1/<KV_APPID>/relay_token，改密钥不用重新部署 */
const DEFAULT_KV_ENDPOINT = 'https://cf-kv.bufanx.top';
const KV_SECRET_KEY = 'relay_token';
/** 密钥缓存时长（秒），kv-manager 改完最多这么久生效 */
const SECRET_TTL = 60;

let secretCache = { secret: '', exp: 0 };

async function hmacHex(secret, message) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const buffer = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function createToken(secret, path) {
  const exp = Math.floor(Date.now() / 1000) + SIGN_TTL;
  const signature = await hmacHex(secret, `${path}|${exp}`);
  return { token: `${exp}.${signature}`, exp };
}

async function verifyToken(secret, path, token) {
  const parts = String(token).split('.');
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = await hmacHex(secret, `${path}|${parts[0]}`);
  return expected === parts[1];
}

/** 从 kv-manager 取访问密钥；没配 KV_APPID / KV_TOKEN 时返回空串（不校验） */
async function resolveSecret(context) {
  const env = context.env || {};
  const appid = String(env.KV_APPID || '').trim();
  const key = String(env.KV_TOKEN || '').trim();
  if (!appid || !key) return { secret: '' };

  if (secretCache.exp > Date.now()) return { secret: secretCache.secret };

  const endpoint = String(env.KV_ENDPOINT || DEFAULT_KV_ENDPOINT).replace(/\/+$/, '');
  const source = `${endpoint}/v1/${encodeURIComponent(appid)}/${KV_SECRET_KEY}`;

  let response;
  try {
    response = await fetch(source, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    });
  } catch (error) {
    return { error: secretError(`读取密钥失败：${error.message}`, source) };
  }

  if (!response.ok) {
    const hint = response.status === 404
      ? `先在 kv-manager 写入 ${appid}/${KV_SECRET_KEY}`
      : '检查 KV_APPID 与 KV_TOKEN 是否属于同一个应用';
    return { error: secretError(`kv-manager 返回 ${response.status}`, source, hint) };
  }

  let secret = '';
  try {
    const data = await response.json();
    secret = String((data && data.value) || '').trim();
  } catch {
    secret = '';
  }
  if (!secret) return { error: secretError('密钥为空', source, `检查 ${appid}/${KV_SECRET_KEY} 的值`) };

  secretCache = { secret, exp: Date.now() + SECRET_TTL * 1000 };
  return { secret };
}

function secretError(error, source, hint = '检查 kv-manager 状态与出网') {
  return json({ error, source, hint }, 503);
}

/** token 有两种：固定密钥（脚本用）、带时效的签名（页面用），返回 null 表示放行 */
async function checkAccess(context, url) {
  const { secret, error } = await resolveSecret(context);
  if (error) return error;
  if (!secret) return null;

  const token = (url.searchParams.get('token') || '').trim();
  if (token === secret) return null;
  if (token && await verifyToken(secret, url.pathname, token)) return null;

  return json(
    {
      error: '缺少或过期的 token',
      hint: '页面会自动到 /d/sign 取签名；脚本直接带长期密钥：&token=<kv-manager 里 relay_token 的值>',
      usage: USAGE,
    },
    401,
  );
}

/** POST /d/sign：为页面签发带时效的链接 token，body 为 { "path": "/d/owner/repo" } */
export async function onSign(context) {
  const { request } = context;

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST' } });
  }

  const url = new URL(request.url);
  const { secret, error } = await resolveSecret(context);
  if (error) return error;

  let path = (url.searchParams.get('path') || '').trim();
  if (!path) {
    try {
      const body = await request.json();
      path = String((body && body.path) || '').trim();
    } catch (error) {
      path = '';
    }
  }

  if (!path.startsWith('/d/')) {
    return json({ error: 'path 必须是 /d/ 开头的下载路径', usage: USAGE }, 400);
  }

  if (!secret) {
    return json({ token: '', exp: 0, ttl: 0, signed: false });
  }

  const { token, exp } = await createToken(secret, path);
  return json({ token, exp, ttl: SIGN_TTL, signed: true });
}

function json(data, status = 200) {
  return new Response(`${JSON.stringify(data, null, 2)}\n`, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
    },
  });
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 去掉协议、github.com 域名、.git 后缀、query 与 hash */
function stripHost(raw) {
  return String(raw || '')
    .trim()
    .replace(/^git@github\.com:/i, '')
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^/]*github\.com\//i, '')
    .split(/[?#]/)[0]
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
}

/** 拆出 owner / repo / ref，兼容 /tree、/blob、/commit、/releases/tag 形式 */
function parseRepoString(raw) {
  const parts = stripHost(raw).split('/').filter(Boolean);
  const verb = (parts[2] || '').toLowerCase();
  let ref = parts.slice(2).join('/');

  if (verb === 'tree' || verb === 'blob' || verb === 'commit' || verb === 'commits') {
    ref = parts.slice(3).join('/');
  } else if (verb === 'releases' && (parts[3] || '').toLowerCase() === 'tag') {
    ref = parts.slice(4).join('/');
  }

  return { owner: parts[0] || '', repo: parts[1] || '', ref };
}

/** 去掉 /d 挂载前缀 */
function stripMount(pathname) {
  const path = pathname.replace(/^\/+/, '');
  if (path === 'd') return '';
  if (path.startsWith('d/')) return path.slice(2);
  const index = path.indexOf('/d/');
  return index >= 0 ? path.slice(index + 3) : path;
}

/**
 * 解析出 { owner, repo, ref, format }，非法输入直接抛错由调用方转成 400。
 * 查询参数只认 url；格式只能写在路径尾。
 */
function parseTarget(url) {
  const query = url.searchParams;
  let owner = '';
  let repo = '';
  let ref = '';

  const source = (query.get('url') || '').trim();
  if (source) {
    const parsed = parseRepoString(source);
    owner = parsed.owner;
    repo = parsed.repo;
    ref = parsed.ref;
  } else {
    // 去掉 /d 挂载前缀，兼容函数被挂在其它前缀下的情况
    const segments = stripMount(url.pathname).split('/').filter(Boolean).map(safeDecode);
    owner = segments[0] || '';
    repo = segments[1] || '';
    ref = segments.slice(2).join('/');
  }

  let format = '';

  // 支持把格式写在路径尾部：/d/owner/repo/main.zip、/d/owner/repo.tar.gz
  const stripSuffix = (value) => {
    if (/\.tar\.gz$/i.test(value)) {
      format = format || 'tar.gz';
      return value.replace(/\.tar\.gz$/i, '');
    }
    if (/\.zip$/i.test(value)) {
      format = format || 'zip';
      return value.replace(/\.zip$/i, '');
    }
    return value;
  };
  repo = stripSuffix(repo);
  ref = stripSuffix(ref);

  format = format || 'zip';

  if (!owner || !repo) {
    throw new Error('缺少仓库名，用法：/d/<owner>/<repo>[/<ref>] 或 /d?url=<完整 GitHub 链接>&token=<访问密钥>');
  }
  if (!NAME_RE.test(owner) || !NAME_RE.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    throw new Error('仓库名不合法');
  }
  if (format !== 'zip' && format !== 'tar.gz') {
    throw new Error(`不支持的格式：${format}（仅支持 zip / tar.gz）`);
  }
  if (ref) {
    if (!REF_RE.test(ref) || ref.split('/').some((part) => part === '..' || part === '.')) {
      throw new Error('ref 不合法');
    }
  }

  return { owner, repo, ref: ref || 'HEAD', format };
}

function buildUpstreamHeaders(request) {
  const headers = new Headers();
  headers.set('user-agent', 'edgeone-github-zip-relay');
  for (const name of ['if-none-match', 'if-modified-since']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/**
 * 只透传必要响应头，避免把回源的 content-encoding 带出去导致内容错乱。
 */
function buildResponseHeaders(upstreamHeaders, fallbackName) {
  const headers = new Headers();

  for (const name of ['content-type', 'content-disposition', 'etag', 'last-modified']) {
    const value = upstreamHeaders.get(name);
    if (value) headers.set(name, value);
  }

  if (!upstreamHeaders.get('content-encoding')) {
    const length = upstreamHeaders.get('content-length');
    if (length) headers.set('content-length', length);
  }

  if (!headers.has('content-disposition')) {
    headers.set('content-disposition', `attachment; filename="${fallbackName}"`);
  }
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/octet-stream');
  }

  headers.set('cache-control', CACHE_CONTROL);
  headers.set('access-control-allow-origin', '*');
  headers.set('access-control-expose-headers', 'content-disposition, content-length, etag');
  return headers;
}

function getCache() {
  try {
    if (typeof caches === 'undefined') return null;
    return caches.default || null;
  } catch {
    return null;
  }
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const url = new URL(request.url);

  const denied = await checkAccess(context, url);
  if (denied) return denied;

  let target;
  try {
    target = parseTarget(url);
  } catch (error) {
    return json({ error: error.message, usage: USAGE }, 400);
  }

  const ext = target.format === 'tar.gz' ? 'tar.gz' : 'zip';
  const refPath = target.ref.split('/').map(encodeURIComponent).join('/');
  const upstreamUrl = `${UPSTREAM}/${target.owner}/${target.repo}/${ext}/${refPath}`;
  const isHead = request.method === 'HEAD';
  const conditional = Boolean(
    request.headers.get('if-none-match') || request.headers.get('if-modified-since'),
  );

  const cache = getCache();
  const cacheKey = new Request(upstreamUrl, { method: 'GET' });

  if (cache && !isHead && !conditional) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('x-relay-cache', 'HIT');
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch {
      // 缓存不可用时直接回源
    }
  }

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method: 'GET',
      headers: buildUpstreamHeaders(request),
      // EdgeOne 运行时默认读取超时只有 15s，大仓库会被中断，这里放宽到上限
      eo: { timeoutSetting: { connectTimeout: 10000, readTimeout: 300000, writeTimeout: 300000 } },
    });
  } catch (error) {
    return json({ error: `回源失败：${error.message}`, upstream: upstreamUrl }, 502);
  }

  if (upstream.status === 304) {
    // 客户端带了 if-none-match，GitHub 判定未变更，直接回 304 让浏览器用本地缓存
    return new Response(null, {
      status: 304,
      headers: buildResponseHeaders(upstream.headers, `${target.repo}-${target.ref}.${ext}`),
    });
  }

  if (!upstream.ok) {
    try {
      await upstream.body?.cancel();
    } catch {
      // ignore
    }
    const notFound = upstream.status === 404;
    return json(
      {
        error: `GitHub 返回 ${upstream.status}`,
        repo: `${target.owner}/${target.repo}`,
        ref: target.ref,
        format: target.format,
        hint: notFound
          ? '仓库或 ref 不存在；私有仓库需要额外配置 token'
          : '请稍后重试，或检查 GitHub 服务状态',
      },
      notFound ? 404 : 502,
    );
  }

  const headers = buildResponseHeaders(upstream.headers, `${target.repo}-${target.ref}.${ext}`);
  headers.set('x-relay-cache', 'MISS');

  if (isHead) {
    try {
      await upstream.body?.cancel();
    } catch {
      // ignore
    }
    return new Response(null, { status: upstream.status, headers });
  }

  const response = new Response(upstream.body, { status: upstream.status, headers });

  if (cache && !conditional && upstream.status === 200 && typeof context.waitUntil === 'function') {
    try {
      context.waitUntil(cache.put(cacheKey, response.clone()));
    } catch {
      // 缓存写入失败不影响本次下载
    }
  }

  return response;
}
