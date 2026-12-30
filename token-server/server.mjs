import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env.local'));
loadEnvFile(path.join(__dirname, '..', 'agent', '.env.local'));
loadEnvFile(path.join(__dirname, '..', 'web', '.env.local'));

const PORT = Number(process.env.TOKEN_SERVER_PORT || process.env.PORT || 3001);
const HOST = process.env.TOKEN_SERVER_HOST || '127.0.0.1';
const LIVEKIT_URL = process.env.LIVEKIT_URL || '';
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || '';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || '';
const DEFAULT_AGENT_NAME = process.env.AGENT_NAME || 'ducky';
const ALLOWED_AGENTS = new Set(
  (process.env.ALLOWED_AGENTS || DEFAULT_AGENT_NAME)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
const AUTH_SECRET = process.env.DUCKY_TOKEN_SECRET || '';
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const ALLOW_INSECURE = process.env.ALLOW_INSECURE_TOKEN_SERVER === 'true';

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 25);
const RATE_LIMIT_MAX_KEYS = 5_000;
const hits = new Map();
const startedAt = Date.now();
const metrics = {
  requestsTotal: 0,
  tokensIssued: 0,
  authFailures: 0,
  rateLimited: 0,
  originRejected: 0,
};

function logEvent(level, event, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'ducky-token-server',
    event,
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else console.log(line);
}

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signLiveKitJwt({ apiKey, apiSecret, identity, name, roomName, agentName, ttlSeconds = 900 }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: apiKey,
    sub: identity,
    name,
    nbf: now,
    exp: now + ttlSeconds,
    video: {
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canPublishData: true,
      canSubscribe: true,
    },
    roomConfig: {
      agents: [{ agentName }],
    },
  };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', apiSecret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${signingInput}.${signature}`;
}

function isDefaultAllowedOrigin(origin) {
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function resolveCorsOrigin(origin) {
  if (!origin) return '';
  if (ALLOWED_ORIGINS.length === 0) {
    return isDefaultAllowedOrigin(origin) ? origin : '';
  }
  if (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)) {
    return origin;
  }
  return '';
}

function setCorsHeaders(req, res) {
  const origin = resolveCorsOrigin(req.headers.origin);
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Ducky-Token',
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function checkRateLimit(ip) {
  const now = Date.now();
  // Prune expired entries opportunistically to prevent unbounded memory growth.
  if (hits.size > 100 || hits.size >= RATE_LIMIT_MAX_KEYS) {
    for (const [key, timestamps] of hits) {
      const fresh = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) hits.delete(key);
      else hits.set(key, fresh);
    }
  }
  const list = (hits.get(ip) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (list.length >= RATE_LIMIT_MAX) {
    hits.set(ip, list);
    return false;
  }
  if (!hits.has(ip) && hits.size >= RATE_LIMIT_MAX_KEYS) {
    return false;
  }
  list.push(now);
  hits.set(ip, list);
  return true;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 32_768) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req) {
  if (!AUTH_SECRET) return true;
  const auth = String(req.headers.authorization || '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const custom = String(req.headers['x-ducky-token'] || '').trim();
  const candidate = bearer || custom;
  if (!candidate) return false;
  const candidateBuf = Buffer.from(candidate, 'utf8');
  const secretBuf = Buffer.from(AUTH_SECRET, 'utf8');
  if (candidateBuf.length !== secretBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, secretBuf);
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

export function createTokenServer() {
  return http.createServer(async (req, res) => {
    const reqStart = Date.now();
    const requestId =
      String(req.headers['x-request-id'] || '').replace(/[^\w-]/g, '').slice(0, 64) ||
      crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    metrics.requestsTotal += 1;

    setCorsHeaders(req, res);

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    res.on('finish', () => {
      if (url.pathname === '/health' && res.statusCode === 200) return;
      logEvent('info', 'http_request', {
        requestId,
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        durationMs: Date.now() - reqStart,
      });
    });

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: Boolean(LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET),
        service: 'ducky-token-server',
        agentName: DEFAULT_AGENT_NAME,
        authRequired: Boolean(AUTH_SECRET),
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        metrics: { ...metrics },
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/token') {
      const origin = req.headers.origin;
      if (origin && !resolveCorsOrigin(origin)) {
        metrics.originRejected += 1;
        sendJson(res, 403, { error: 'Origin not allowed.', requestId });
        return;
      }

      const forwardedIp = TRUST_PROXY
        ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
        : '';
      const ip = forwardedIp || req.socket.remoteAddress || 'local';

      if (!checkRateLimit(ip)) {
        metrics.rateLimited += 1;
        sendJson(res, 429, { error: 'Too many requests. Please wait a minute.', requestId });
        return;
      }

      if (!isAuthorized(req)) {
        metrics.authFailures += 1;
        sendJson(res, 401, { error: 'Unauthorized. Check your Ducky API token.', requestId });
        return;
      }

      if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
        logEvent('error', 'missing_livekit_credentials', { requestId });
        sendJson(res, 500, {
          error: 'Server is missing LiveKit configuration.',
          requestId,
        });
        return;
      }

      try {
        const body = await readJsonBody(req);
        const requestedAgent = String(
          body?.room_config?.agents?.[0]?.agentName ||
            body?.room_config?.agents?.[0]?.agent_name ||
            DEFAULT_AGENT_NAME,
        ).trim();
        const agentName = ALLOWED_AGENTS.has(requestedAgent)
          ? requestedAgent
          : DEFAULT_AGENT_NAME;
        const participantName = 'user';
        const participantIdentity = `ducky_ext_user_${crypto.randomBytes(4).toString('hex')}`;
        const roomName = `ducky_room_${crypto.randomBytes(4).toString('hex')}`;

        const participantToken = signLiveKitJwt({
          apiKey: LIVEKIT_API_KEY,
          apiSecret: LIVEKIT_API_SECRET,
          identity: participantIdentity,
          name: participantName,
          roomName,
          agentName,
        });

        metrics.tokensIssued += 1;
        sendJson(res, 200, {
          serverUrl: LIVEKIT_URL,
          roomName,
          participantName,
          participantToken,
        });
      } catch (error) {
        sendJson(res, 400, {
          error: error instanceof Error ? error.message : 'Bad request',
          requestId,
        });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found', requestId });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const isLocalHost = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';
  if (!isLocalHost && !AUTH_SECRET && !ALLOW_INSECURE) {
    logEvent('error', 'insecure_bind_refused', { host: HOST });
    process.exit(1);
  }

  const server = createTokenServer();
  server.listen(PORT, HOST, () => {
    logEvent('info', 'server_started', {
      host: HOST,
      port: PORT,
      auth: AUTH_SECRET ? 'enabled' : 'local-open',
      agentName: DEFAULT_AGENT_NAME,
      credentialsConfigured: Boolean(LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET),
    });
  });

  const shutdown = (signal) => {
    logEvent('info', 'server_shutting_down', { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
