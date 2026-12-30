import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

process.env.LIVEKIT_URL = 'wss://demo.livekit.cloud';
process.env.LIVEKIT_API_KEY = 'devkey';
process.env.LIVEKIT_API_SECRET = 'devsecret123456789012345678901234';
process.env.DUCKY_TOKEN_SECRET = 'abcde';
process.env.AGENT_NAME = 'ducky';
process.env.RATE_LIMIT_MAX = '20';

const { createTokenServer } = await import('./server.mjs');

async function withServer(fn) {
  const server = createTokenServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('health endpoint returns status, metrics, and request id', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-request-id'));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.authRequired, true);
    assert.equal(body.agentName, 'ducky');
    assert.equal(typeof body.uptimeSeconds, 'number');
    assert.equal(typeof body.metrics.requestsTotal, 'number');
  });
});

test('rejects disallowed origin and multi-byte unauthorized bearer tokens', async () => {
  await withServer(async (baseUrl) => {
    const evil = await fetch(`${baseUrl}/api/token`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Authorization: 'Bearer abcde' },
    });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);

    const utf8 = await fetch(`${baseUrl}/api/token`, {
      method: 'POST',
      headers: { Origin: 'chrome-extension://abcdef', Authorization: 'Bearer ééééé' },
    });
    assert.equal(utf8.status, 401);
  });
});

test('issues HMAC-signed JWT pinned to configured agent for allowed extension origin', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/token`, {
      method: 'POST',
      headers: {
        Origin: 'chrome-extension://abcdef',
        'Content-Type': 'application/json',
        Authorization: 'Bearer abcde',
      },
      body: JSON.stringify({ room_config: { agents: [{ agentName: 'attacker-agent' }] } }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), 'chrome-extension://abcdef');
    const data = await res.json();
    assert.equal(data.serverUrl, 'wss://demo.livekit.cloud');

    const [eh, ep, sig] = data.participantToken.split('.');
    const expectedSig = crypto
      .createHmac('sha256', process.env.LIVEKIT_API_SECRET)
      .update(`${eh}.${ep}`)
      .digest('base64url');
    assert.equal(sig, expectedSig);

    const claims = JSON.parse(Buffer.from(ep, 'base64url').toString('utf8'));
    assert.equal(claims.roomConfig.agents[0].agentName, 'ducky');
    assert.equal(claims.video.roomJoin, true);
  });
});
