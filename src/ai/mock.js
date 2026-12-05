'use strict';
/** Deterministic provider for tests. handler(call) may return an object or throw. */
class MockProvider {
  constructor(handler) { this.name = 'mock'; this.model = 'mock-1'; this.calls = []; this.handler = handler; }
  async generateJSON(call) { this.calls.push(call); return this.handler(call, this.calls.length); }
}
module.exports = { MockProvider };
