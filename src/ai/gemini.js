'use strict';
const { ProviderError } = require('./provider');

class GeminiProvider {
  constructor({ apiKey, model, baseUrl, timeoutMs }) {
    if (!apiKey) throw new Error('GEMINI_API_KEY is required');
    Object.assign(this, { name: 'gemini', model, baseUrl, timeoutMs });
    // Key lives in a closure-only field so it is never serialised or logged by accident.
    Object.defineProperty(this, '_key', { value: apiKey, enumerable: false });
  }
  async generateJSON({ system, prompt, schema }) {
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024, responseMimeType: 'application/json', responseSchema: schema },
    };
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this._key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new ProviderError('timeout', 'AI provider timed out');
      throw new ProviderError('network', 'AI provider unreachable');
    }
    if (!res.ok) {
      const kind = res.status === 429 ? 'rate_limited' : res.status === 401 || res.status === 403 ? 'auth' : res.status >= 500 ? 'unavailable' : 'bad_request';
      throw new ProviderError(kind, `AI provider returned HTTP ${res.status}`);
    }
    let json;
    try { json = await res.json(); } catch { throw new ProviderError('invalid_output', 'AI provider returned non-JSON'); }
    const text = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text;
    if (typeof text !== 'string') throw new ProviderError('invalid_output', 'AI provider returned no content');
    try { return JSON.parse(text); } catch { throw new ProviderError('invalid_output', 'AI output was not valid JSON'); }
  }
}
module.exports = { GeminiProvider };
