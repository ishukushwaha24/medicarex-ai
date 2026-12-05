'use strict';
/** Provider abstraction: anything with generateJSON({system, prompt, schema}) -> object. */
class ProviderError extends Error {
  constructor(kind, message) { super(message); this.name = 'ProviderError'; this.kind = kind; }
}
module.exports = { ProviderError };
