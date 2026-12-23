#!/usr/bin/env node
/**
 * Black-box smoke test for a running sciwork instance.
 *
 * Usage:
 *   E2E_CONTROL_URL=http://127.0.0.1:3001 \
 *   E2E_GATEWAY_URL=http://127.0.0.1 \
 *   E2E_REPO_URL=https://github.com/owner/repo \
 *   E2E_REPO_FOLDER=docs \
 *   node tests/e2e/smoke.mjs
 *
 * The script imports E2E_REPO_URL's selected folder as a documentation repo,
 * starts its own local echo/SSE/WebSocket upstream, creates and removes
 * temporary proxy routes, and removes the repository again when done. Use a
 * disposable sciwork instance/data directory.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const controlUrl = (process.env.E2E_CONTROL_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
const gatewayUrl = (process.env.E2E_GATEWAY_URL ?? 'http://127.0.0.1').replace(/\/$/, '');
const apiToken = process.env.E2E_API_TOKEN ?? '';
const workbenchPath = (process.env.E2E_WORKBENCH_PATH ?? '/sciwork').replace(/\/+$/, '');
const repoUrl = process.env.E2E_REPO_URL;
const repoFolder = process.env.E2E_REPO_FOLDER;
const repoRef = process.env.E2E_REPO_REF;

assert.ok(
  repoUrl,
  'E2E_REPO_URL is required: the document library only accepts GitHub/Gitea repositories',
);

const createdRoutes = [];
let createdRepoName = null;
let passed = 0;

function step(name, fn) {
  const started = Date.now();
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      process.stdout.write(`  ok  ${name} (${Date.now() - started}ms)\n`);
    });
}

function apiHeaders(extra = {}) {
  const headers = { accept: 'application/json', ...extra };
  if (apiToken) {
    headers['x-api-token'] = apiToken;
  }
  return headers;
}

async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${controlUrl}/api/v1${path}`, {
    method,
    headers: apiHeaders({
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, json, text };
}

/** Send one JSON-RPC request to the gateway MCP endpoint (`/mcp`). */
async function mcpRpc(method, params, { id = 1, token = apiToken } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) {
    headers['x-api-token'] = token;
  }
  const response = await fetch(`${gatewayUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, json, text };
}

function encodeDocId(id) {
  return id.split('/').map(encodeURIComponent).join('/');
}

async function createRoute(input) {
  const { response, json, text } = await api('/proxy/routes', { method: 'POST', body: input });
  assert.equal(response.status, 201, `create route failed: ${response.status} ${text}`);
  assert.ok(json?.id, 'created route has an id');
  createdRoutes.push(json.id);
  return json;
}

async function deleteRoute(id) {
  const { response } = await api(`/proxy/routes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  assert.ok([200, 204, 404].includes(response.status));
}

function startLocalUpstream() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.url?.startsWith('/reset')) {
        // Deterministically exercise a failed upstream connection (502) even
        // on hosts where closed loopback ports silently drop instead of RST.
        req.socket.destroy();
        return;
      }
      if (req.url?.startsWith('/sse')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write('data: first\n\n');
        setTimeout(() => {
          res.end('data: second\n\n');
        }, 150);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream': 'sciwork-e2e' });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          bodyLength: body.length,
          bodySha256: createHash('sha256').update(body).digest('hex'),
        }),
      );
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        wss,
        port: address.port,
        close: () =>
          new Promise((done) => {
            for (const client of wss.clients) client.terminate();
            wss.close();
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WebSocket connect timeout: ${url}`));
    }, 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function rawRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function nextMessage(ws, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), timeoutMs);
    ws.once('message', (data, isBinary) => {
      clearTimeout(timer);
      resolve({ data: data.toString(), isBinary });
    });
  });
}

const upstream = await startLocalUpstream();
const upstreamUrl = `http://127.0.0.1:${upstream.port}`;
const gatewayWsUrl = gatewayUrl.replace(/^http/, 'ws');
const summary = [];
let docRootName = '';

try {
  await step('control API health', async () => {
    const { response, json } = await api('/health');
    assert.equal(response.status, 200);
    assert.equal(json?.status, 'ok');
    assert.equal(json?.name, 'sciwork');
    summary.push(`health=${json.status} v${json.version}`);
  });

  await step('web console is served', async () => {
    const response = await fetch(`${controlUrl}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    const html = await response.text();
    assert.match(html, /<div id="root">/);
    const spa = await fetch(`${controlUrl}/services`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="root">/);
    assert.match(response.headers.get('x-content-type-options') ?? '', /nosniff/);
  });

  await step('theme boot script is served before the app bundle', async () => {
    const boot = await fetch(`${controlUrl}/theme-boot.js`);
    assert.equal(boot.status, 200);
    assert.match(boot.headers.get('content-type') ?? '', /javascript/);
    const source = await boot.text();
    assert.match(source, /sciwork\.theme/);
    assert.match(source, /data-theme/);
    const html = await (await fetch(`${controlUrl}/`)).text();
    const bootIndex = html.indexOf('theme-boot.js');
    const moduleIndex = html.indexOf('type="module"');
    assert.ok(bootIndex >= 0, 'index.html references theme-boot.js');
    assert.ok(
      moduleIndex < 0 || bootIndex < moduleIndex,
      'theme boot runs before the module bundle',
    );
  });

  await step('gateway portal and /sciwork workbench entry', async () => {
    assert.equal(workbenchPath, '/sciwork', 'smoke expects the default workbench path');
    const portal = await fetch(`${gatewayUrl}/`);
    assert.equal(portal.status, 200);
    assert.match(portal.headers.get('content-type') ?? '', /text\/html/);
    const portalHtml = await portal.text();
    assert.match(portalHtml, /服务导航|sciwork/);
    assert.ok(portalHtml.includes(`${workbenchPath}/`), 'portal links to the workbench');
    const redirect = await fetch(`${gatewayUrl}${workbenchPath}`, { redirect: 'manual' });
    assert.ok([301, 302, 307, 308].includes(redirect.status), 'bare workbench path redirects');
    assert.equal(redirect.headers.get('location'), `${workbenchPath}/`);

    const workbench = await fetch(`${gatewayUrl}${workbenchPath}/`);
    assert.equal(workbench.status, 200);
    const workbenchHtml = await workbench.text();
    assert.ok(
      workbenchHtml.includes(`<base href="${workbenchPath}/">`),
      'gateway workbench HTML carries the /sciwork base href',
    );
    assert.match(workbenchHtml, /theme-boot\.js/);
    const boot = await fetch(`${gatewayUrl}${workbenchPath}/theme-boot.js`);
    assert.equal(boot.status, 200);

    const health = await fetch(`${gatewayUrl}${workbenchPath}/api/v1/health`);
    assert.equal(health.status, 200);
    const denied = await fetch(`${gatewayUrl}${workbenchPath}/api/v1/docs/stats`);
    assert.equal(
      denied.status,
      apiToken ? 401 : 403,
      'workbench API requires a configured token (401 when configured, gateway 403 when unset)',
    );
    if (apiToken) {
      const allowed = await fetch(`${gatewayUrl}${workbenchPath}/api/v1/docs/stats`, {
        headers: apiHeaders(),
      });
      assert.equal(allowed.status, 200, 'gateway workbench API accepts the API token');
      const detail = await fetch(`${gatewayUrl}${workbenchPath}/api/v1/docs`, {
        headers: apiHeaders(),
      });
      assert.equal(detail.status, 200);
    }
  });

  await step('MCP endpoint: auth, initialize, tools/list and tools/call', async () => {
    if (apiToken) {
      const denied = await mcpRpc('ping', undefined, { token: null });
      assert.equal(denied.response.status, 401, 'MCP rejects a missing token');
      assert.ok(denied.json?.error, 'MCP auth failure is a JSON-RPC error');
      assert.equal(denied.text.includes(apiToken), false, 'MCP error does not echo the token');
    }

    const initialized = await mcpRpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'sciwork-smoke', version: '1.0' },
    });
    assert.equal(initialized.response.status, 200, initialized.text);
    assert.equal(initialized.json?.result?.serverInfo?.name, 'sciwork');
    assert.equal(initialized.json?.result?.serverInfo?.version, '0.10.0');
    assert.equal(initialized.response.headers.get('mcp-session-id'), null, 'stateless MCP');

    const ping = await mcpRpc('ping');
    assert.equal(ping.response.status, 200);
    assert.deepEqual(ping.json?.result, {});

    const listed = await mcpRpc('tools/list', {});
    assert.equal(listed.response.status, 200, listed.text);
    const names = (listed.json?.result?.tools ?? []).map((tool) => tool.name);
    assert.equal(names.length, 31, 'all 31 MCP tools are listed');
    assert.equal(new Set(names).size, names.length, 'MCP tool names are unique');
    for (const expected of [
      'search_docs',
      'get_doc',
      'list_doc_repos',
      'list_repo_categories',
      'create_repo_tag',
      'discover_repo_tags',
      'list_taxonomy_history',
      'create_proxy_route',
      'get_status',
    ]) {
      assert.ok(names.includes(expected), `tools/list includes ${expected}`);
    }

    const called = await mcpRpc('tools/call', {
      name: 'list_doc_repos',
      arguments: {},
    });
    assert.equal(called.response.status, 200, called.text);
    assert.notEqual(called.json?.result?.isError, true, called.text);
    const payload = JSON.parse(called.json?.result?.content?.[0]?.text ?? 'null');
    assert.ok(Array.isArray(payload?.items), 'MCP list_doc_repos returns its JSON payload');

    const status = await mcpRpc('tools/call', { name: 'get_status', arguments: {} });
    assert.equal(status.response.status, 200, status.text);
    const statusPayload = JSON.parse(status.json?.result?.content?.[0]?.text ?? 'null');
    assert.equal(statusPayload?.status, 'ok');
    assert.equal(statusPayload?.name, 'sciwork');
    assert.equal(statusPayload?.version, '0.10.0');
  });

  let repoCard;
  await step('repository discovery finds the docs folders', async () => {
    const { response, json, text } = await api('/docs/repos/discover', {
      method: 'POST',
      body: { url: repoUrl, ...(repoRef ? { ref: repoRef } : {}) },
    });
    assert.equal(response.status, 200, text);
    assert.ok(Array.isArray(json?.candidates), 'discovery returns candidates');
    assert.ok(json.candidates.length > 0, 'should discover at least one docs folder');
    assert.ok(
      json.candidates.every(
        (candidate) =>
          typeof candidate.path === 'string' &&
          candidate.path.length > 0 &&
          typeof candidate.markdownCount === 'number' &&
          typeof candidate.recommended === 'boolean',
      ),
      'candidates carry path/markdownCount/recommended',
    );
    assert.ok(
      json.candidates.filter((candidate) => candidate.recommended).length <= 1,
      'at most one recommended candidate',
    );
  });

  await step('import a repository folder as one documentation card', async () => {
    const body = {
      url: repoUrl,
      ...(repoFolder ? { folder: repoFolder } : {}),
      ...(repoRef ? { ref: repoRef } : {}),
    };
    const { response, json, text } = await api('/docs/repos', { method: 'POST', body });
    assert.equal(response.status, 201, text);
    assert.ok(json?.name, 'added repo has a slug name');
    assert.ok(json?.folder, 'added repo has a selected folder');
    assert.ok(json.counts.docs > 0, 'added repo has indexed docs');
    assert.equal(json.category, null, 'new repository starts without a category');
    assert.equal(json.autoRegisterTags, true, 'autoRegisterTags defaults to true');
    assert.equal(typeof json.counts.tags, 'number', 'repo counts include tag definitions');
    assert.ok(json.counts.tags > 0, 'frontmatter tags are auto-registered on import');
    assert.ok(Array.isArray(json.folders), 'added repo returns the folder hierarchy');
    assert.equal(json.provider, repoUrl.startsWith('https://github.com') ? 'github' : 'gitea');
    createdRepoName = json.name;
    repoCard = json;
    summary.push(`repo=${json.name} docs=${json.counts.docs}`);
  });

  await step('repository cards preserve docs folder hierarchy and filtering', async () => {
    const list = await api('/docs/repos');
    assert.equal(list.response.status, 200);
    const card = list.json.items.find((item) => item.name === repoCard.name);
    assert.ok(card, 'imported repository appears as a card');
    assert.equal(card.counts.docs, repoCard.counts.docs);
    assert.equal(card.category, null, 'repo card exposes the unassigned category');
    assert.equal(card.autoRegisterTags, true, 'repo card exposes autoRegisterTags');
    assert.ok(card.counts.tags > 0, 'repo card exposes the active tag definition count');
    assert.ok(
      card.folders.some((folder) => folder.path === 'research' && folder.docCount >= 3),
      'research folder is present in the tree',
    );
    assert.ok(
      card.folders.some((folder) => folder.path === 'course/undergraduate'),
      'nested docs folders are preserved',
    );
    assert.ok(
      card.folders.some((folder) => folder.path === 'book/reading-notes'),
      'deep book folders are preserved',
    );
    assert.ok(card.rootDocs >= 1, 'top-level README is counted as a root document');

    const research = await api(
      `/docs?repo=${encodeURIComponent(card.name)}&folder=research&pageSize=100`,
    );
    assert.equal(research.response.status, 200);
    assert.ok(research.json.total >= 3, 'folder filter returns direct docs in research/');
    assert.ok(
      research.json.items.every(
        (doc) => doc.id.startsWith(`${card.name}/research/`) && doc.path.startsWith('research/'),
      ),
      'folder query is an exact direct-folder filter',
    );

    const rootDocs = await api(`/docs?repo=${encodeURIComponent(card.name)}&folder=&pageSize=100`);
    assert.equal(rootDocs.response.status, 200);
    assert.ok(rootDocs.json.total >= 1, 'empty folder selects root docs');
    assert.ok(
      rootDocs.json.items.every((doc) => doc.path === 'README.md'),
      'root folder lists only root-level docs',
    );
    // folder without repo must be rejected by validation.
    const invalid = await api('/docs?folder=research');
    assert.equal(invalid.response.status, 400);
  });

  await step('repository taxonomy: categories, assignment, tag refresh and history', async () => {
    const categories = await api('/docs/repo-categories');
    assert.equal(categories.response.status, 200, categories.text);
    const categoryItems = categories.json?.items;
    assert.ok(Array.isArray(categoryItems), 'repo categories endpoint returns items');
    assert.ok(
      categoryItems.every(
        (item) =>
          typeof item.id === 'string' &&
          typeof item.slug === 'string' &&
          typeof item.name === 'string' &&
          typeof item.repoCount === 'number' &&
          item.deletedAt === null,
      ),
      'active categories carry id/slug/name/repoCount',
    );
    const bySlug = new Map(categoryItems.map((item) => [item.slug, item]));
    for (const slug of ['research', 'software', 'course']) {
      assert.ok(bySlug.has(slug), `default repository category ${slug} exists`);
    }
    const research = bySlug.get('research');
    assert.ok(research?.id, 'research category has an id');

    const assigned = await api(`/docs/repos/${encodeURIComponent(repoCard.name)}`, {
      method: 'PATCH',
      body: { categoryId: research.id },
    });
    assert.equal(assigned.response.status, 200, assigned.text);
    assert.equal(assigned.json?.category?.id, research.id);
    assert.equal(assigned.json?.category?.slug, 'research');

    const filtered = await api('/docs/repos?category=research');
    assert.equal(filtered.response.status, 200, filtered.text);
    assert.ok(
      filtered.json.items.some((item) => item.name === repoCard.name),
      'category filter includes the assigned repository',
    );
    assert.ok(
      filtered.json.items.every((item) => item.category?.slug === 'research'),
      'category filter only returns repositories in that category',
    );
    const otherCategory = await api('/docs/repos?category=software');
    assert.equal(otherCategory.response.status, 200);
    assert.equal(
      otherCategory.json.items.some((item) => item.name === repoCard.name),
      false,
      'an unrelated category filter excludes the repository',
    );

    const tagList = await api(`/docs/repos/${encodeURIComponent(repoCard.name)}/tags`);
    assert.equal(tagList.response.status, 200, tagList.text);
    const tags = tagList.json?.items;
    assert.ok(Array.isArray(tags) && tags.length > 0, 'frontmatter tags were auto-registered');
    assert.ok(
      tags.every(
        (tag) =>
          typeof tag.id === 'string' &&
          typeof tag.slug === 'string' &&
          typeof tag.docCount === 'number' &&
          tag.deletedAt === null,
      ),
      'tag definitions carry id/slug/docCount',
    );
    const targetTag = [...tags].sort((a, b) => b.docCount - a.docCount)[0];
    assert.ok(targetTag.docCount > 0, 'at least one registered tag is used by documents');

    const discover = await api(`/docs/repos/${encodeURIComponent(repoCard.name)}/tags/discover`, {
      method: 'POST',
    });
    assert.equal(discover.response.status, 200, discover.text);
    assert.ok(Array.isArray(discover.json?.unknown), 'discover returns unknown tag candidates');

    const tagQuery = (tagName) =>
      `/docs?repo=${encodeURIComponent(repoCard.name)}&tag=${encodeURIComponent(tagName)}&pageSize=100`;
    const beforeDelete = await api(tagQuery(targetTag.name));
    assert.equal(beforeDelete.response.status, 200);
    assert.ok(beforeDelete.json.total > 0, 'documents match the registered tag before deletion');

    const deleted = await api(
      `/docs/repos/${encodeURIComponent(repoCard.name)}/tags/${encodeURIComponent(targetTag.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(deleted.response.status, 200, deleted.text);
    assert.equal(typeof deleted.json?.deletedAt, 'number', 'deleted tag keeps a tombstone');

    const activeAfterDelete = await api(`/docs/repos/${encodeURIComponent(repoCard.name)}/tags`);
    assert.equal(activeAfterDelete.response.status, 200);
    assert.equal(
      activeAfterDelete.json.items.some((tag) => tag.id === targetTag.id),
      false,
      'soft-deleted tag disappears from the active list',
    );
    const allAfterDelete = await api(
      `/docs/repos/${encodeURIComponent(repoCard.name)}/tags?includeDeleted=true`,
    );
    assert.equal(allAfterDelete.response.status, 200);
    assert.ok(
      allAfterDelete.json.items.some(
        (tag) => tag.id === targetTag.id && typeof tag.deletedAt === 'number',
      ),
      'includeDeleted lists the tombstone',
    );
    const afterDelete = await api(tagQuery(targetTag.name));
    assert.equal(afterDelete.response.status, 200);
    assert.equal(afterDelete.json.total, 0, 'soft-deleted tag is removed from document tags');

    const restored = await api(
      `/docs/repos/${encodeURIComponent(repoCard.name)}/tags/${encodeURIComponent(targetTag.id)}/restore`,
      { method: 'POST' },
    );
    assert.equal(restored.response.status, 200, restored.text);
    assert.equal(restored.json?.deletedAt, null, 'restored tag is active again');
    const afterRestore = await api(tagQuery(targetTag.name));
    assert.equal(afterRestore.response.status, 200);
    assert.ok(afterRestore.json.total > 0, 'restored tag refreshes document tags again');

    // Restore the repository to its original uncategorized state so the smoke
    // run leaves no temporary assignment behind.
    const cleared = await api(`/docs/repos/${encodeURIComponent(repoCard.name)}`, {
      method: 'PATCH',
      body: { categoryId: null },
    });
    assert.equal(cleared.response.status, 200, cleared.text);
    assert.equal(cleared.json?.category, null, 'repository category can be cleared');
    const afterClear = await api('/docs/repos?category=research');
    assert.equal(afterClear.response.status, 200);
    assert.equal(
      afterClear.json.items.some((item) => item.name === repoCard.name),
      false,
      'cleared repository leaves the category filter',
    );

    const history = await api(
      `/docs/taxonomy/history?repo=${encodeURIComponent(repoCard.name)}&limit=200`,
    );
    assert.equal(history.response.status, 200, history.text);
    const actions = (history.json?.items ?? []).map((event) => event.action);
    for (const action of [
      'repo_added',
      'repo_category_assigned',
      'repo_category_cleared',
      'repo_tag_deleted',
      'repo_tag_restored',
    ]) {
      assert.ok(actions.includes(action), `taxonomy history includes ${action}`);
    }

    const mcpCategories = await mcpRpc('tools/call', {
      name: 'list_repo_categories',
      arguments: {},
    });
    assert.equal(mcpCategories.response.status, 200, mcpCategories.text);
    assert.notEqual(mcpCategories.json?.result?.isError, true, mcpCategories.text);
    const mcpCategoryPayload = JSON.parse(mcpCategories.json?.result?.content?.[0]?.text ?? 'null');
    assert.ok(
      mcpCategoryPayload?.items?.some((item) => item.slug === 'research'),
      'MCP list_repo_categories returns the category dictionary',
    );
  });

  let docs = [];
  let stats;
  await step('docs index & statistics', async () => {
    const statsResult = await api('/docs/stats');
    assert.equal(statsResult.response.status, 200);
    stats = statsResult.json;
    assert.ok(stats.totalDocs > 0, 'docs index is not empty');
    assert.equal(stats.fts.tokenizer, 'trigram');
    assert.equal('byCategory' in stats, false, 'stats no longer expose legacy byCategory');
    assert.equal('categories' in stats, false, 'stats no longer expose legacy categories');
    assert.ok(Array.isArray(stats.tags), 'stats expose tag facets');
    assert.ok(typeof stats.totalTags === 'number' && stats.totalTags > 0, 'tags are counted');
    assert.ok(
      stats.tags.some((facet) => typeof facet.value === 'string' && facet.count > 0),
      'tag facets carry value/count',
    );
    assert.equal(stats.errors.length, 0, `index errors: ${JSON.stringify(stats.errors)}`);
    assert.ok(
      Array.isArray(stats.repos) &&
        stats.repos.some((repo) => repo.name === repoCard.name && repo.docCount > 0),
      'stats list imported repositories',
    );
    assert.equal('watching' in stats, false, 'stats no longer expose a local watcher');
    assert.equal('roots' in stats, false, 'stats no longer expose local roots');
    const list = await api('/docs?pageSize=100');
    assert.equal(list.response.status, 200);
    docs = list.json.items;
    assert.equal(list.json.total, stats.totalDocs);
    summary.push(`docs=${stats.totalDocs} tags=${stats.totalTags}`);
  });

  await step('doc detail, TOC and sanitized HTML', async () => {
    const target = docs.find((d) => d.path.endsWith('凸优化笔记.md')) ?? docs[0];
    assert.ok(target, 'at least one document');
    docRootName = target.id.split('/')[0];
    const { response, json } = await api(`/docs/${encodeDocId(target.id)}`);
    assert.equal(response.status, 200);
    assert.equal(json.id, target.id);
    assert.equal('category' in json, false, 'doc detail no longer exposes legacy category');
    assert.equal(
      'category' in (json.frontmatter ?? {}),
      false,
      'doc frontmatter ignores legacy category',
    );
    assert.ok(json.html.length > 100);
    assert.ok(Array.isArray(json.toc) && json.toc.length > 0);
    assert.doesNotMatch(json.html, /<script\b/i);
    assert.doesNotMatch(json.html, /\son\w+\s*=/i);
    const links = [...json.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(
      links.some((href) => href.startsWith('/docs/')),
      'relative .md links are rewritten',
    );
    const img = await api(
      '/docs/' +
        encodeDocId(docs.find((d) => d.path === 'literature/文献卡片模板.md')?.id ?? target.id),
    );
    assert.equal(img.response.status, 200);
    summary.push(`toc=${json.toc.length} links=${links.length}`);
  });

  await step('math renders as inline KaTeX and display math blocks', async () => {
    const target = docs.find((d) => d.path.endsWith('凸优化笔记.md'));
    assert.ok(target, 'sample math document is present in the imported repository');
    const { response, json } = await api(`/docs/${encodeDocId(target.id)}`);
    assert.equal(response.status, 200);
    assert.ok(json.html.includes('class="katex"'), 'inline KaTeX output is present');
    assert.ok(json.html.includes('class="math-block"'), 'block math wrapper is present');
    assert.ok(json.html.includes('class="katex-display"'), 'display math is present');
    assert.ok(
      json.html.includes('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">'),
      'block MathML is present',
    );
    assert.ok(json.html.includes('<annotation encoding="application/x-tex">'), 'TeX annotation');
    assert.ok(json.html.includes('\\theta_{k+1}'), 'display formula content is rendered');
    assert.ok(json.html.includes('\\eta'), 'inline formula content is rendered');
    assert.equal(json.html.includes('$$'), false, 'math delimiters are consumed');
    assert.equal(json.html.includes('sciworkmath'), false, 'internal placeholders are replaced');
  });

  await step('repository assets with traversal protection', async () => {
    const docRoot = docRootName;
    const asset = await fetch(
      `${controlUrl}/api/v1/assets/${encodeURIComponent(docRoot)}/assets/research-loop.svg`,
      { headers: apiHeaders() },
    );
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') ?? '', /image\/svg\+xml/);
    assert.match(asset.headers.get('x-content-type-options') ?? '', /nosniff/);
    assert.match(asset.headers.get('content-security-policy') ?? '', /sandbox/);
    for (const attack of [
      `/api/v1/assets/${encodeURIComponent(docRoot)}/..%2F..%2F..%2Fpackage.json`,
      `/api/v1/assets/${encodeURIComponent(docRoot)}/%2e%2e/%2e%2e/etc/passwd`,
      `/api/v1/docs/${encodeURIComponent(docRoot)}/..%2F..%2Fpackage.json`,
    ]) {
      const response = await fetch(`${controlUrl}${attack}`, { headers: apiHeaders() });
      assert.ok([400, 404].includes(response.status), `${attack} -> ${response.status}`);
    }
  });

  await step('Chinese full-text search (FTS trigram + short LIKE fallback)', async () => {
    const empty = await api('/search?q=');
    assert.equal(empty.response.status, 200);
    assert.equal(empty.json.mode, 'empty');
    assert.equal(empty.json.total, 0);
    const fts = await api(`/search?q=${encodeURIComponent('梯度下降')}`);
    assert.equal(fts.response.status, 200);
    assert.equal(fts.json.mode, 'fts');
    assert.ok(fts.json.total > 0, 'FTS query should match');
    assert.ok(fts.json.items.some((item) => item.snippet.includes('<mark>')));
    const short = await api(`/search?q=${encodeURIComponent('科研')}`);
    assert.equal(short.response.status, 200);
    assert.equal(short.json.mode, 'like');
    assert.ok(short.json.total > 0, '2-char LIKE fallback should match');
    assert.ok(short.json.items.some((item) => item.snippet.includes('<mark>')));
    const inRepo = await api(
      `/search?q=${encodeURIComponent('梯度下降')}&repo=${encodeURIComponent(repoCard.name)}`,
    );
    assert.equal(inRepo.response.status, 200);
    assert.ok(inRepo.json.total > 0, 'repo-scoped search should match');
    assert.ok(
      inRepo.json.items.every((item) => item.id.startsWith(`${repoCard.name}/`)),
      'repo filter restricts search results',
    );
    for (const q of [
      'Transformer',
      'OR',
      'AND',
      '"',
      '*',
      'foo-bar',
      '( ) :',
      '%_\\',
      '不存在的词xyz',
    ]) {
      const weird = await api(`/search?q=${encodeURIComponent(q)}`);
      assert.equal(weird.response.status, 200, `special query ${q}`);
      assert.equal(weird.json.query, q);
    }
    summary.push(`fts=${fts.json.total} like=${short.json.total}`);
  });

  let echoRoute;
  await step('proxy route CRUD + hot reload', async () => {
    echoRoute = await createRoute({
      name: 'e2e-echo',
      prefix: '/__e2e',
      upstreams: [upstreamUrl],
      stripPrefix: true,
      headers: { 'X-E2E-Added': 'yes' },
      healthCheck: { enabled: false, path: '/' },
    });
    const list = await api('/proxy/routes');
    assert.equal(list.response.status, 200);
    assert.ok(list.json.items.some((r) => r.id === echoRoute.id));
    assert.ok(list.json.gateway.baseUrl.length > 0);
    // update -> hot reload: add a second upstream to exercise round robin
    const updated = await api(`/proxy/routes/${encodeURIComponent(echoRoute.id)}`, {
      method: 'PUT',
      body: {
        name: 'e2e-echo',
        prefix: '/__e2e',
        upstreams: [upstreamUrl],
        stripPrefix: true,
        headers: { 'X-E2E-Added': 'updated' },
        healthCheck: { enabled: false, path: '/' },
      },
    });
    assert.equal(updated.response.status, 200, updated.text);
    const portal = await fetch(`${gatewayUrl}/`);
    assert.equal(portal.status, 200);
    const portalHtml = await portal.text();
    assert.ok(portalHtml.includes('e2e-echo'), 'portal lists the manually added route');
    assert.ok(portalHtml.includes('/__e2e/'), 'portal links the route prefix');
  });

  await step('HTTP proxy: headers, request-id, query, body streaming and 2MB upload', async () => {
    const requestId = 'e2e-request-0001';
    const response = await fetch(`${gatewayUrl}/__e2e/hello/world?x=1&y=%E4%B8%AD%E6%96%87`, {
      headers: { 'x-request-id': requestId },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-request-id'), requestId);
    assert.equal(response.headers.get('x-upstream'), 'sciwork-e2e');
    const json = await response.json();
    assert.equal(json.url, '/hello/world?x=1&y=%E4%B8%AD%E6%96%87');
    assert.equal(json.headers['x-e2e-added'], 'updated');
    assert.equal(json.headers['x-request-id'], requestId);
    assert.match(json.headers['x-forwarded-for'], /127\.0\.0\.1/);
    assert.equal(json.headers['x-forwarded-proto'], 'http');
    assert.ok(json.headers['x-forwarded-host']);
    // The proxy's own HTTP client may legitimately open a keep-alive connection
    // to the upstream, so a `connection` header generated on that hop is fine.
    // Client-supplied hop-by-hop headers (including names listed in
    // Connection) must never reach the upstream.
    assert.ok(
      json.headers.connection === undefined ||
        ['keep-alive', 'close'].includes(json.headers.connection),
      `unexpected connection header forwarded: ${json.headers.connection}`,
    );
    assert.equal(json.headers['x-hop-secret'], undefined);
    assert.equal(json.headers['proxy-connection'], undefined);

    // `fetch`/undici does not reliably put arbitrary names into the Connection
    // header, so use a raw HTTP request to verify connection-listed hop-by-hop
    // stripping on the real gateway.
    const hop = await rawRequest(`${gatewayUrl}/__e2e/hop-by-hop`, {
      headers: {
        connection: 'x-hop-secret, close',
        'x-hop-secret': 'must-not-forward',
        'proxy-connection': 'keep-alive',
      },
    });
    assert.equal(hop.statusCode, 200);
    const hopJson = JSON.parse(hop.text);
    assert.equal(hopJson.headers['x-hop-secret'], undefined);
    assert.equal(hopJson.headers['proxy-connection'], undefined);
    assert.equal(hopJson.headers['x-forwarded-for'] !== undefined, true);

    const payload = Buffer.alloc(2 * 1024 * 1024, 0x5a);
    const upload = await fetch(`${gatewayUrl}/__e2e/upload`, {
      method: 'POST',
      body: payload,
      headers: { 'content-type': 'application/octet-stream' },
    });
    assert.equal(upload.status, 200);
    const uploadJson = await upload.json();
    assert.equal(uploadJson.bodyLength, payload.length);
    assert.equal(uploadJson.bodySha256, createHash('sha256').update(payload).digest('hex'));
  });

  await step('SSE is streamed through the gateway', async () => {
    const started = Date.now();
    const response = await fetch(`${gatewayUrl}/__e2e/sse`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    const firstAt = Date.now() - started;
    let text = decoder.decode(first.value, { stream: true });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    assert.match(text, /data: first/);
    assert.match(text, /data: second/);
    assert.ok(firstAt < 250, `first SSE chunk took ${firstAt}ms (looks buffered)`);
  });

  await step('gateway 502 JSON when the upstream resets the connection', async () => {
    const dead = await createRoute({
      name: 'e2e-dead',
      prefix: '/__e2e-dead',
      upstreams: [upstreamUrl],
      stripPrefix: true,
      healthCheck: { enabled: false, path: '/' },
    });
    const response = await fetch(`${gatewayUrl}/__e2e-dead/reset`);
    assert.equal(response.status, 502);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    const json = await response.json();
    assert.equal(json.error.code, 'BAD_GATEWAY');
    assert.ok(json.error.requestId);
    await deleteRoute(dead.id);
    createdRoutes.splice(createdRoutes.indexOf(dead.id), 1);
  });

  await step('gateway 404 JSON for an unknown path', async () => {
    const response = await fetch(`${gatewayUrl}/__no_such_route__/x`);
    assert.equal(response.status, 404);
    const json = await response.json();
    assert.equal(json.error.code, 'NO_ROUTE');
    assert.ok(json.error.requestId);
  });

  await step('SSRF: metadata IP is rejected by the management API', async () => {
    const { response, json } = await api('/proxy/routes', {
      method: 'POST',
      body: {
        name: 'e2e-ssrf',
        prefix: '/__e2e-ssrf',
        upstreams: ['http://169.254.169.254/latest/meta-data'],
        healthCheck: { enabled: false, path: '/' },
      },
    });
    assert.ok(
      [400, 403].includes(response.status),
      `SSRF route was not rejected: ${response.status}`,
    );
    assert.ok(json?.error?.code);
  });

  await step('WebSocket upgrade is proxied', async () => {
    const wsRoute = await createRoute({
      name: 'e2e-ws',
      prefix: '/__e2e-ws',
      upstreams: [upstreamUrl],
      stripPrefix: true,
      headers: { 'X-WS-Test': '1' },
      healthCheck: { enabled: false, path: '/' },
    });
    const ws = await connectWs(`${gatewayWsUrl}/__e2e-ws/ws?room=42`, { 'x-ws-client': 'yes' });
    try {
      const replyPromise = nextMessage(ws);
      ws.send('你好，sciwork websocket');
      const reply = await replyPromise;
      assert.equal(reply.data, '你好，sciwork websocket');
      assert.equal(reply.isBinary, false);
    } finally {
      ws.close();
    }
    // Let the upstream side finish closing before deleting the route.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await deleteRoute(wsRoute.id);
    createdRoutes.splice(createdRoutes.indexOf(wsRoute.id), 1);
  });

  process.stdout.write(`\nAll ${passed} smoke checks passed.\n${summary.join(' | ')}\n`);
} finally {
  for (const id of createdRoutes.splice(0)) {
    try {
      await deleteRoute(id);
    } catch {
      // best-effort cleanup
    }
  }
  if (createdRepoName) {
    try {
      await api(`/docs/repos/${encodeURIComponent(createdRepoName)}`, { method: 'DELETE' });
    } catch {
      // best-effort cleanup
    }
  }
  await upstream.close();
}
