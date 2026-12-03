/**
 * GitHub 仓库压缩包中转（EdgeOne Pages Functions）
 *
 * 路由：/gh/<owner>/<repo>[/<ref>]
 * 例：
 *   /gh/TencentEdgeOne/pages-templates              → 默认分支 zip
 *   /gh/TencentEdgeOne/pages-templates/main         → 指定分支
 *   /gh/facebook/react/v18.3.1.tar.gz               → 指定 tag，tar.gz
 *   /gh/facebook/react/feat/new-hooks               → 分支名带斜杠
 *   /gh?repo=owner/repo&ref=main&format=zip         → query 形式
 */

const UPSTREAM = 'https://codeload.github.com';
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,255}$/;

const CACHE_TTL = 86400;
const CACHE_CONTROL = `public, max-age=${CACHE_TTL}, stale-while-revalidate=604800`;

const USAGE = {
  pattern: '/gh/<owner>/<repo>[/<ref>][.zip|.tar.gz]',
  examples: [
    '/gh/TencentEdgeOne/pages-templates',
    '/gh/TencentEdgeOne/pages-templates/main',
    '/gh/facebook/react/v18.3.1.tar.gz',
    '/gh?repo=facebook/react&ref=main&format=zip',
  ],
};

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

/**
 * 解析出 { owner, repo, ref, format }，非法输入直接抛错由调用方转成 400。
 */
function parseTarget(url) {
  const query = url.searchParams;
  let owner = '';
  let repo = '';
  let ref = '';

  const repoParam = (query.get('repo') || '').trim();
  if (repoParam) {
    const normalized = repoParam
      .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = normalized.split('/').filter(Boolean);
    owner = parts[0] || '';
    repo = parts[1] || '';
    ref = parts.slice(2).join('/');
  } else {
    // 从 /gh/... 之后取路径，兼容函数被挂在其它前缀下的情况
    let path = url.pathname;
    const mount = path.indexOf('/gh/');
    path = mount >= 0 ? path.slice(mount + 3) : path;

    const segments = path.split('/').filter(Boolean).map(safeDecode);
    owner = segments[0] || '';
    repo = segments[1] || '';
    ref = segments.slice(2).join('/');
  }

  if (query.get('ref')) ref = query.get('ref').trim();

  let format = (query.get('format') || '').toLowerCase().replace(/^\./, '');
  if (format === 'tar' || format === 'tgz') format = 'tar.gz';

  // 支持把格式写在路径尾部：/gh/owner/repo/main.zip、/gh/owner/repo.tar.gz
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
    throw new Error('缺少仓库名，用法：/gh/<owner>/<repo>[/<ref>]');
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
