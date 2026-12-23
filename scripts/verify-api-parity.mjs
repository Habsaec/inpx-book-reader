/**
 * API parity: the Android client (inpxClient.ts + the WebView reader fork) vs INPX Library Server.
 *
 * Checks (fail → exit 1):
 *  - HTTP method + path pairs (not paths only) for every API call extracted from the client code:
 *    apiJson / apiPostJson / apiPutJson / apiDelete / apiFetch / apiFetchWithTimeout / fetch,
 *    including calls whose URL is built by the bookRef helpers or local consts;
 *  - the WebView reader fork's own api('METHOD', path) calls (server reader routes);
 *  - non-/api delivery paths: GET/HEAD /health, GET /download/:id (?format=…);
 *  - b64 (book ids with NUL/control chars) URL rewrites: every prefix the client builds must be
 *    rewritten by src/middleware/book-ref-rewrite.js (or have an explicit route, e.g. shelves);
 *  - the download-format registry: client-readable formats (`downloadFormatPreference.ts`),
 *    the options offered in the app, the docs/agents documented list and the server's
 *    src/download-formats.js must agree (catches KEPUB3-style drift);
 *  - reader-critical endpoints must exist with the expected method.
 *
 * Zero-dependency: Node built-ins + the TypeScript compiler already used by `npm run lint`.
 * Exit codes: 0 — parity OK, 1 — parity failures, 2 — the server sibling checkout is missing.
 * Safe to run after `npm run build:app`: only source files are read.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverRoot = path.resolve(process.env.INPX_SERVER_ROOT || path.join(root, '../inpx-library-server'));
const routesDir = path.join(serverRoot, 'src/routes');
const serverEntry = path.join(serverRoot, 'src/server.js');
const clientFile = path.join(root, 'src/lib/inpxClient.ts');
const bookRefFile = path.join(root, 'src/lib/bookRef.ts');
const formatPrefsFile = path.join(root, 'src/lib/downloadFormatPreference.ts');
const settingsTabFile = path.join(root, 'src/components/SyncSettingsTab.tsx');
const readerForkFile = path.join(root, 'public/inpx-reader/reader.js');
const agentDocs = ['AGENTS.md', 'docs/agents/api-integration.md', 'docs/agents/android-features.md', 'docs/agents/reader-sync-notes.md']
  .map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
const srcDir = path.join(root, 'src');

const failures = [];
const warnings = [];
const fail = (message, details = []) => failures.push({ message, details });

function normalize(p) {
  return p
    // `${q}` glued to a segment is a query string suffix (`/api/reader-sync-index${q}`), not a path param.
    .replace(/([^/])\$\{[^}]+\}/g, '$1')
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, ':param')
    .replace(/\([^)]*\)/g, '') // express regex groups like :view(recent|...)
    .replace(/\?.*$/, '')
    .replace(/\/+$/, '')
    .replace(/\/$/, '');
}

/** Slice the server path out of a string that may carry a base URL (`${base}/api/...`). */
function extractServerPath(raw) {
  const text = String(raw || '');
  const match = /(\/(?:api|download|health)(?:\/|$))/i.exec(text);
  if (!match) return '';
  return text.slice(match.index);
}

// ── Server routes ────────────────────────────────────────────────────────────

const ROUTE_RE = /app\.(get|post|put|patch|delete)\(\s*(?:\[\s*)?['"`](\/[^'"`]+)['"`]/g;
const ARRAY_ROUTE_RE = /app\.(get|post|put|patch|delete)\(\s*\[([\s\S]*?)\]/g;

function collectServerRoutes() {
  const routes = new Map(); // "METHOD /path" -> file
  if (!fs.existsSync(serverRoot)) {
    console.error('Server repo not found:', serverRoot);
    process.exit(2);
  }
  const files = new Set();
  const collectJs = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collectJs(full);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.add(full);
    }
  };
  if (fs.existsSync(path.join(serverRoot, 'src'))) {
    for (const f of fs.readdirSync(path.join(serverRoot, 'src'))) {
      if (f.endsWith('.js')) files.add(path.join(serverRoot, 'src', f));
    }
  }
  collectJs(routesDir);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(serverRoot, file);
    for (const m of text.matchAll(ROUTE_RE)) {
      routes.set(`${m[1].toUpperCase()} ${normalize(m[2])}`, rel);
    }
    // app.get(['/a', '/b'], …) — collect every string inside the array.
    for (const m of text.matchAll(ARRAY_ROUTE_RE)) {
      for (const lit of m[2].matchAll(/['"`](\/[^'"`]+)['"`]/g)) {
        routes.set(`${m[1].toUpperCase()} ${normalize(lit[1])}`, rel);
      }
    }
  }
  return routes;
}

const serverRoutes = collectServerRoutes();

function samePath(a, b) {
  const aParts = a.split('/');
  const bParts = b.split('/');
  if (aParts.length !== bParts.length) return false;
  for (let i = 0; i < aParts.length; i++) {
    if (aParts[i] === ':param' || bParts[i] === ':param') continue;
    if (aParts[i] !== bParts[i]) return false;
  }
  return true;
}

/** @returns {{ok:true}|{ok:false, methodMismatches:string[]}} */
function matchRoute(method, routePath) {
  const key = `${method} ${routePath}`;
  if (serverRoutes.has(key)) return { ok: true };
  const methodMismatches = [];
  for (const serverKey of serverRoutes.keys()) {
    const [serverMethod, serverPath] = serverKey.split(' ', 2);
    if (!samePath(routePath, serverPath)) continue;
    if (serverMethod === method) return { ok: true };
    methodMismatches.push(serverMethod);
  }
  return { ok: false, methodMismatches };
}

// ── Client calls (inpxClient.ts AST) ─────────────────────────────────────────

const SOURCE = ts.createSourceFile(
  clientFile,
  fs.readFileSync(clientFile, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);

const constPaths = new Map(); // name -> [{initializer, scopeStart}] (scopeStart -1 = module level)
function isFunctionLike(node) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node)
    || ts.isSetAccessorDeclaration(node);
}
function scopeStartOf(node) {
  let current = node;
  while (current) {
    if (isFunctionLike(current)) return current.getStart(SOURCE);
    current = current.parent;
  }
  return -1;
}
function collectConsts() {
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const scopeStart = scopeStartOf(node);
      const list = constPaths.get(node.name.text) || [];
      list.push({ initializer: node.initializer, scopeStart });
      constPaths.set(node.name.text, list);
    }
    ts.forEachChild(node, visit);
  }
  visit(SOURCE);
}

const KNOWN_CALL_HELPERS = {
  apiBookPath: (args) => {
    const suffix = suffixText(args[1]);
    return [`/api/books/:param${suffix ? `/${suffix}` : ''}`];
  },
  downloadBookPath: () => ['/download/:param'],
  apiReadPath: () => ['/api/read/:param'],
  apiBookmarkPath: () => ['/api/bookmarks/:param'],
  apiWantPath: () => ['/api/want/:param'],
  apiSendToEreaderPath: () => ['/api/send-to-ereader/:param'],
  apiRatingPath: () => ['/api/rating/:param'],
  apiReadingHistoryPath: () => ['/api/reading-history/:param'],
  coverApiPath: () => ['/api/books/:param/cover-thumb', '/api/books/:param/cover'],
  bookFileDownloadUrl: () => ['/download/:param'],
  bookContentUrl: () => ['/api/books/:param/content'],
};

/** Literal or template (`bookmarks/${bmId}`) → `bookmarks/:param`. */
function suffixText(arg) {
  if (!arg) return '';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (ts.isTemplateExpression(arg)) {
    let text = arg.head.text;
    for (const span of arg.templateSpans) text += `:param${span.literal.text}`;
    return text;
  }
  return '';
}

function lineOf(node) {
  const pos = node.getStart(SOURCE);
  return SOURCE.getLineAndCharacterOfPosition(pos).line + 1;
}

/** Resolve an expression to the server paths it may request. */
function resolvePath(expr, scopeStart, depth = 0) {
  if (!expr || depth > 6) return [];
  if (ts.isStringLiteralLike(expr)) {
    const p = extractServerPath(expr.text);
    return p ? [p] : [];
  }
  if (ts.isTemplateExpression(expr)) {
    let text = expr.head.text;
    const spans = [...expr.templateSpans];
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const nested = resolvePath(span.expression, scopeStart, depth + 1);
      if (nested.length) {
        text += nested.length === 1 ? nested[0] : ':param';
      } else {
        // An unresolved substitution is a path segment when it sits on a trailing slash
        // (`/api/shelves/${id}`) or before a `/` literal. Otherwise a glued tail substitution is
        // an optional query suffix (`/api/reader-sync-index${q}`, `/api/reading-stats/year${…}`).
        const isPathSegment = text.endsWith('/') || span.literal.text.startsWith('/');
        if (isPathSegment) text += ':param';
      }
      text += span.literal.text;
    }
    const p = extractServerPath(text);
    return p ? [p] : [];
  }
  if (ts.isParenthesizedExpression(expr)) return resolvePath(expr.expression, scopeStart, depth + 1);
  if (ts.isConditionalExpression(expr)) {
    return [
      ...resolvePath(expr.whenTrue, scopeStart, depth + 1),
      ...resolvePath(expr.whenFalse, scopeStart, depth + 1),
    ];
  }
  if (ts.isIdentifier(expr)) {
    const candidates = (constPaths.get(expr.text) || []).filter(
      (candidate) => candidate.scopeStart === -1 || candidate.scopeStart === scopeStart,
    );
    return candidates.flatMap((candidate) => resolvePath(candidate.initializer, scopeStart, depth + 1));
  }
  if (ts.isCallExpression(expr)) {
    if (ts.isIdentifier(expr.expression)) {
      const helper = KNOWN_CALL_HELPERS[expr.expression.text];
      if (helper) return helper(expr.arguments);
    }
    return [];
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = resolvePath(expr.left, scopeStart, depth + 1);
    const right = resolvePath(expr.right, scopeStart, depth + 1);
    return [...left, ...right];
  }
  return [];
}

function initMethod(init, scopeStart, depth = 0) {
  if (!init || depth > 3) return '';
  if (!ts.isObjectLiteralExpression(init)) {
    if (ts.isIdentifier(init)) {
      const candidates = (constPaths.get(init.text) || []).filter(
        (candidate) => candidate.scopeStart === -1 || candidate.scopeStart === scopeStart,
      );
      for (const candidate of candidates) {
        const method = initMethod(candidate.initializer, scopeStart, depth + 1);
        if (method) return method;
      }
    }
    return '';
  }
  for (const prop of init.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'method') {
      if (ts.isStringLiteralLike(prop.initializer)) return prop.initializer.text.toUpperCase();
    }
    // `{ ...init, signal }` — the method lives in the spread source.
    if (ts.isSpreadAssignment(prop) && ts.isIdentifier(prop.expression)) {
      const candidates = (constPaths.get(prop.expression.text) || []).filter(
        (candidate) => candidate.scopeStart === -1 || candidate.scopeStart === scopeStart,
      );
      for (const candidate of candidates) {
        const method = initMethod(candidate.initializer, scopeStart, depth + 1);
        if (method) return method;
      }
    }
  }
  return '';
}

const CALL_SPECS = [
  // helper name, path argument index, fixed method ('' = from init at methodArg)
  { name: 'apiJson', pathArg: 1, method: '', methodArg: 2 },
  { name: 'apiPostJson', pathArg: 1, method: 'POST' },
  { name: 'apiPutJson', pathArg: 1, method: 'PUT' },
  { name: 'apiDelete', pathArg: 1, method: 'DELETE' },
  { name: 'apiDeleteIfPresent', pathArg: 1, method: 'DELETE' },
  { name: 'apiFetch', pathArg: 1, method: '', methodArg: 2 },
  { name: 'apiFetchWithTimeout', pathArg: 1, method: '', methodArg: 2 },
  { name: 'softFetchJson', pathArg: 1, method: 'GET' },
  { name: 'fetch', pathArg: 0, method: '', methodArg: 1 },
];

function collectClientCalls() {
  const calls = new Map(); // "METHOD /path" -> {line, source}
  function add(method, routePath, node) {
    const normalized = normalize(routePath);
    if (!normalized.startsWith('/api/') && !normalized.startsWith('/download') && !normalized.startsWith('/health')) return;
    if (normalized.startsWith('/api/proxy') || normalized.startsWith('/api/admin') || normalized.startsWith('/api/operations')) return;
    const key = `${method} ${normalized}`;
    if (!calls.has(key)) calls.set(key, { line: lineOf(node), source: 'inpxClient.ts' });
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const spec = ts.isIdentifier(node.expression)
        ? CALL_SPECS.find((s) => s.name === node.expression.text)
        : null;
      if (spec) {
        const scopeStart = scopeStartOf(node);
        const method = spec.method || initMethod(node.arguments[spec.methodArg], scopeStart) || 'GET';
        for (const p of resolvePath(node.arguments[spec.pathArg], scopeStart)) add(method, p, node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(SOURCE);
  return calls;
}

// ── Client calls (WebView reader fork api() helper) ──────────────────────────

/** reader.js: api('METHOD', '/path' + id) → /api/books/:id + path */
function collectReaderForkCalls() {
  const calls = new Map();
  if (!fs.existsSync(readerForkFile)) return calls;
  const text = fs.readFileSync(readerForkFile, 'utf8');
  const lines = text.split('\n');
  const callRe = /api\(\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*([^,)]+)/g;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const m of line.matchAll(callRe)) {
      const method = m[1].toUpperCase();
      const expr = m[2];
      const chunks = [...expr.matchAll(/'([^']*)'|"([^"]*)"/g)];
      if (!chunks.length) continue;
      let suffix = '';
      let lastEnd = 0;
      for (const chunk of chunks) {
        const literal = chunk[1] ?? chunk[2] ?? '';
        const gap = expr.slice(lastEnd, chunk.index);
        if (lastEnd > 0 && gap.includes('+')) suffix += ':param';
        suffix += literal;
        lastEnd = chunk.index + chunk[0].length;
      }
      if (lastEnd > 0 && expr.slice(lastEnd).includes('+')) suffix += ':param';
      if (!suffix.startsWith('/')) continue;
      const routePath = normalize(`/api/books/:param${suffix.endsWith('/') ? suffix.slice(0, -1) : suffix}`);
      calls.set(`${method} ${routePath}`, { line: i + 1, source: 'reader.js api()' });
    }
  }
  return calls;
}

// ── Literal scan (any other source file building a server URL) ──────────────

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'i18n') continue;
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const SERVER_PATH_START_RE = /(\/(?:api|download|health)(?:\/|$))/i;

function collectLiteralPaths() {
  const paths = new Map();
  for (const file of collectSourceFiles(srcDir)) {
    // inpxClient.ts is covered by the call-based extraction; bookRef.ts builds path prefixes
    // (checked by the b64 coverage below), not complete URLs.
    if (file === clientFile || file === bookRefFile) continue;
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    function resolveLocal(node) {
      if (ts.isStringLiteralLike(node)) return node.text;
      if (ts.isTemplateExpression(node)) {
        let text = node.head.text;
        for (const span of node.templateSpans) text += `:param${span.literal.text}`;
        return text;
      }
      return '';
    }
    function visit(node) {
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
        const raw = resolveLocal(node);
        const match = SERVER_PATH_START_RE.exec(raw);
        if (match) {
          const before = raw.slice(0, match.index);
          // A server URL is either the whole literal or is built on a dynamic base
          // (`${base}/health`); prose in UI strings («… /api/profile endpoint …») is not a URL.
          const isUrl = match.index === 0 || before.includes('${') || /:param\/?$/.test(before);
          if (isUrl) {
            const normalized = normalize(raw.slice(match.index));
            if (!normalized.startsWith('/api/proxy') && normalized !== '/' && !paths.has(normalized)) {
              const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
              paths.set(normalized, { line: line + 1, file: path.relative(root, file) });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return paths;
}

// ── b64 rewrite coverage ─────────────────────────────────────────────────────

function checkB64Coverage() {
  const middlewareFile = path.join(serverRoot, 'src/middleware/book-ref-rewrite.js');
  const middlewareRegistered = fs.existsSync(serverEntry)
    && fs.readFileSync(serverEntry, 'utf8').includes('bookRefUrlRewrite');
  if (!fs.existsSync(middlewareFile)) {
    fail('server middleware book-ref-rewrite.js is missing');
    return 0;
  }
  const middleware = fs.readFileSync(middlewareFile, 'utf8');
  // Regex literals in the middleware escape slashes (`\/api\/books\/b64\/`).
  const middlewareNorm = middleware.replace(/\\\//g, '/');
  const loopPrefixes = (/for \(const prefix of \[([\s\S]*?)\]\)/.exec(middleware) || [, ''])[1];
  const clientText = fs.readFileSync(bookRefFile, 'utf8');
  const prefixes = new Set();
  for (const m of clientText.matchAll(/\b(?:bookSegment|apiActionPath)\(\s*'([^']+)'/g)) prefixes.add(m[1]);
  for (const prefix of [...prefixes].sort()) {
    // Explicit `path.match(/^\/download\/b64\/…/)` per prefix, or the shared loop
    // `for (const prefix of ['/api/read', …]) new RegExp(prefix + '/b64/…')`.
    const direct = middlewareNorm.includes(`${prefix}/b64/`);
    const inLoop = loopPrefixes.includes(`'${prefix}'`) && middlewareNorm.includes('b64');
    if (!direct && !inLoop) {
      fail(`b64 rewrite missing on server for prefix ${prefix}`, ['src/middleware/book-ref-rewrite.js']);
    }
  }
  if (!middlewareRegistered) fail('bookRefUrlRewrite middleware is not registered in src/server.js');
  // Shelves books get an explicit route instead of the middleware rewrite.
  const shelfB64 = '/api/shelves/:param/books/b64/:param';
  if (![...serverRoutes.keys()].some((key) => key === `DELETE ${shelfB64}`)) {
    fail('server has no DELETE /api/shelves/:id/books/b64/:ref route', [`client uses ${shelfB64}`]);
  }
  return prefixes.size;
}

// ── Download-format enum registry ───────────────────────────────────────────

function parseJsStringList(text) {
  const m = /FB2_CONVERTIBLE_FORMATS\s*=\s*\[([\s\S]*?)\]/.exec(text);
  return m ? [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] || x[2]) : [];
}

function parseStringMap(text, name) {
  const m = new RegExp(`\\b${name}\\s*(?::[^=]+)?=\\s*\\{([\\s\\S]*?)\\}`).exec(text);
  const out = new Map();
  if (!m) return out;
  for (const x of m[1].matchAll(/([A-Za-z0-9_]+)\s*:\s*'([^']*)'/g)) out.set(x[1], x[2]);
  return out;
}

function checkDownloadFormats() {
  const serverFormatsFile = path.join(serverRoot, 'src/download-formats.js');
  if (!fs.existsSync(serverFormatsFile)) {
    fail('server src/download-formats.js is missing');
    return;
  }
  const serverText = fs.readFileSync(serverFormatsFile, 'utf8');
  const convertible = parseJsStringList(serverText);
  const zipMatch = /FB2_ZIP_FORMAT\s*=\s*'([^']+)'/.exec(serverText);
  const serverLabels = parseStringMap(serverText, 'FORMAT_LABELS');
  const serverFormats = new Set(['fb2', zipMatch ? zipMatch[1] : 'fb2zip', ...convertible]);
  if (serverFormats.size <= 2) fail('could not read the server download-format list', ['src/download-formats.js FB2_CONVERTIBLE_FORMATS']);

  const clientText = fs.readFileSync(formatPrefsFile, 'utf8');
  const clientReadable = parseStringMap(clientText, 'APP_READABLE_FORMATS');
  const clientLabels = parseStringMap(clientText, 'FORMAT_LABELS');
  if (!clientLabels.size || !serverLabels.size) fail('could not read client/server FORMAT_LABELS');
  const optionsText = fs.readFileSync(settingsTabFile, 'utf8');
  const optionsBlock = /APP_DOWNLOAD_FORMAT_OPTIONS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(optionsText);
  const optionCodes = optionsBlock
    ? [...optionsBlock[1].matchAll(/\[\s*'([a-z0-9_]*)'\s*,/g)].map((m) => m[1]).filter(Boolean)
    : [];
  if (!optionCodes.length) fail('could not read APP_DOWNLOAD_FORMAT_OPTIONS from SyncSettingsTab.tsx');

  const docs = agentDocs;
  const docsSentence = /Приложение берёт\s+((?:`[^`]+`\s*\/\s*)*`[^`]+`)/.exec(docs);
  const docsFormats = docsSentence ? [...docsSentence[1].matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()) : [];
  if (!docsFormats.length) fail('could not read the app-readable download-format list from docs/agents');

  for (const code of clientReadable.keys()) {
    if (!serverFormats.has(code)) fail(`client format ${code} is unknown to the server`, ['downloadFormatPreference.ts APP_READABLE_FORMATS vs src/download-formats.js']);
  }
  for (const code of optionCodes) {
    if (!clientReadable.has(code)) fail(`app download-format option ${code} is not readable by the app`, ['SyncSettingsTab.tsx ↔ downloadFormatPreference.ts']);
    if (!serverFormats.has(code)) fail(`app downloads-format option ${code} is unknown to the server`, ['SyncSettingsTab.tsx APP_DOWNLOAD_FORMAT_OPTIONS']);
  }
  for (const code of docsFormats) {
    if (!clientReadable.has(code)) fail(`docs/agents documents readable format ${code} but downloadFormatPreference.ts does not follow it`, ['docs/agents ↔ downloadFormatPreference.ts']);
    if (!serverFormats.has(code)) fail(`docs/agents documents format ${code} the server does not implement`, ['docs/agents ↔ src/download-formats.js']);
  }
  const undocumentedClient = [...clientReadable.keys()].filter((code) => code !== 'fb2zip' && !docsFormats.includes(code));
  if (undocumentedClient.length) {
    fail('client follows formats missing from docs/agents list', [`docs/agents: ${docsFormats.join(', ')}`, `client: ${[...clientReadable.keys()].join(', ')}`]);
  }
  // The server's EPUB/KEPUB family is what the app can open: all of it must be followed.
  const serverEpubFamily = [...serverFormats].filter((code) => /^(epub|kepub)/.test(code));
  for (const code of serverEpubFamily) {
    if (!clientReadable.has(code)) fail(`server offers ${code}, but the app does not treat it as a readable EPUB`, ['src/download-formats.js ↔ downloadFormatPreference.ts']);
  }
  // Shared labels must stay in sync where both sides define them.
  for (const [code, label] of clientLabels) {
    if (!serverFormats.has(code)) fail(`client label for unknown server format ${code}`, ['downloadFormatPreference.ts FORMAT_LABELS']);
    if (serverLabels.has(code) && serverLabels.get(code) !== label) {
      fail(`format label mismatch for ${code}`, [`client: ${label}`, `server: ${serverLabels.get(code)}`]);
    }
  }
}

// ── Docs: reader docs/agents documents /api endpoints (warning only) ──────────

function collectAgentsEndpoints() {
  const text = agentDocs;
  const endpoints = new Map();
  for (const m of text.matchAll(/`(GET|POST|PUT|PATCH|DELETE)\s+(\/api[^`]+)`/g)) {
    endpoints.set(`${m[1]} ${normalize(m[2])}`, true);
  }
  return endpoints;
}

// ── Run ─────────────────────────────────────────────────────────────────────

collectConsts();
const calls = new Map([...collectClientCalls(), ...collectReaderForkCalls()]);
const literalPaths = collectLiteralPaths();
const agentsEndpoints = collectAgentsEndpoints();

console.log(`Server routes:   ${serverRoutes.size}`);
console.log(`Client calls:    ${calls.size} (inpxClient.ts + reader.js api())`);
console.log(`Source literals: ${literalPaths.size} (other client files)`);
console.log(`API docs:        ${agentsEndpoints.size} endpoints documented\n`);

for (const [key, where] of [...calls].sort()) {
  const [method, routePath] = key.split(' ', 2);
  const result = matchRoute(method, routePath);
  if (result.ok) continue;
  if (result.methodMismatches.length) {
    fail(`method mismatch: ${method} ${routePath}`, [
      `client: ${where.source}:${where.line}`,
      `server has: ${result.methodMismatches.join(', ')} ${routePath}`,
    ]);
  } else {
    fail(`no server route: ${method} ${routePath}`, [`client: ${where.source}:${where.line}`]);
  }
}

for (const [routePath, where] of [...literalPaths].sort()) {
  const known = [...serverRoutes.keys()].some((serverKey) => samePath(serverKey.split(' ', 2)[1], routePath));
  if (!known) fail(`no server route for URL built in ${where.file}:${where.line}`, [routePath]);
}

const b64Prefixes = checkB64Coverage();
checkDownloadFormats();

const readerCritical = [
  ['GET', '/api/profile'],
  ['GET', '/api/catalog'],
  ['GET', '/api/books/:param/meta'],
  ['GET', '/api/books/:param/position'],
  ['POST', '/api/books/:param/position'],
  ['POST', '/api/books/:param/position/release'],
  ['GET', '/api/books/:param/reader-sync-meta'],
  ['GET', '/api/reader-activity-sync-meta'],
  ['GET', '/api/reader-sync-index'],
  ['GET', '/health'],
  ['GET', '/download/:param'],
];
for (const [method, routePath] of readerCritical) {
  const result = matchRoute(method, routePath);
  if (!result.ok) fail(`critical reader endpoint missing on server: ${method} ${routePath}`, result.methodMismatches);
}

const checkDocs = [
  ['GET', '/api/reader-activity-sync-meta'],
  ['POST', '/api/reading-history/:param'],
  ['GET', '/api/books/:param/reader-sync-meta'],
];
for (const [method, routePath] of checkDocs) {
  if (!agentsEndpoints.has(`${method} ${routePath}`) && matchRoute(method, routePath).ok) {
    warnings.push(`Document in docs/agents if not already: ${method} ${routePath}`);
  }
}

if (warnings.length) {
  console.warn('⚠️  Warnings:');
  for (const message of warnings) console.warn('  ', message);
  console.warn('');
}

if (failures.length) {
  console.error(`❌ API parity failures (${failures.length}):`);
  for (const { message, details } of failures) {
    console.error('  ', message);
    for (const detail of details) console.error('      ', detail);
  }
  console.error('');
  process.exit(1);
}

console.log(`✅ Client/server API parity OK (${calls.size} calls, ${b64Prefixes} b64 prefixes, download formats in sync).`);
