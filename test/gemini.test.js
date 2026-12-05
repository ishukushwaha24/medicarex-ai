'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { GeminiProvider } = require('../src/ai/gemini');

function fake(handler) {
  return new Promise((ok) => { const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => handler(req, res, b)); }); s.listen(0, () => ok({ s, url: `http://127.0.0.1:${s.address().port}/v1beta` })); });
}
const mk = (url, timeoutMs = 2000) => new GeminiProvider({ apiKey: 'SECRET_KEY_ABC', model: 'gemini-test', baseUrl: url, timeoutMs });

test('sends the key only in a header (never in the URL or body) and parses structured JSON', async () => {
  let seen;
  const { s, url } = await fake((req, res, body) => { seen = { url: req.url, key: req.headers['x-goog-api-key'], body: JSON.parse(body) }; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"answer":"ok"}' }] } }] })); });
  const out = await mk(url).generateJSON({ system: 'sys', prompt: 'p', schema: { type: 'OBJECT' } });
  s.close();
  assert.deepEqual(out, { answer: 'ok' });
  assert.equal(seen.key, 'SECRET_KEY_ABC');
  assert.ok(!seen.url.includes('SECRET_KEY_ABC') && !JSON.stringify(seen.body).includes('SECRET_KEY_ABC'));
  assert.equal(seen.url, '/v1beta/models/gemini-test:generateContent');
  assert.equal(seen.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(seen.body.systemInstruction.parts[0].text, 'sys');
});

test('the key is not enumerable, so it cannot leak through JSON/logging of the provider object', () => {
  const p = mk('http://x');
  assert.ok(!JSON.stringify(p).includes('SECRET_KEY_ABC'));
  assert.ok(!require('node:util').inspect(p).includes('SECRET_KEY_ABC'));
});

for (const [status, kind] of [[429, 'rate_limited'], [401, 'auth'], [403, 'auth'], [503, 'unavailable'], [400, 'bad_request']]) {
  test(`HTTP ${status} maps to ${kind} without leaking the response body`, async () => {
    const { s, url } = await fake((_q, res) => { res.statusCode = status; res.end('provider said SECRET_KEY_ABC is bad'); });
    await assert.rejects(mk(url).generateJSON({ system: 's', prompt: 'p', schema: {} }), (e) => e.kind === kind && !e.message.includes('SECRET_KEY_ABC'));
    s.close();
  });
}

test('timeout, malformed JSON and empty candidates are reported as typed errors', async () => {
  let { s, url } = await fake(() => { /* never responds */ });
  await assert.rejects(mk(url, 150).generateJSON({ system: 's', prompt: 'p', schema: {} }), (e) => e.kind === 'timeout');
  s.closeAllConnections(); s.close();
  ({ s, url } = await fake((_q, res) => res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not json {' }] } }] }))));
  await assert.rejects(mk(url).generateJSON({ system: 's', prompt: 'p', schema: {} }), (e) => e.kind === 'invalid_output');
  s.close();
  ({ s, url } = await fake((_q, res) => res.end(JSON.stringify({ candidates: [] }))));
  await assert.rejects(mk(url).generateJSON({ system: 's', prompt: 'p', schema: {} }), (e) => e.kind === 'invalid_output');
  s.close();
  await assert.rejects(mk('http://127.0.0.1:1/v1beta').generateJSON({ system: 's', prompt: 'p', schema: {} }), (e) => e.kind === 'network');
});
