'use strict';
/** In-memory mirror of the sanitized operational snapshot, one per (session, hospital). */
function createStore(ttlMs) {
  const m = new Map();
  const key = (s) => `${s.sid}:${s.hid}`;
  function sweep(now) { for (const [k, v] of m) if (now - v.receivedAt > ttlMs) m.delete(k); }
  return {
    put(session, snapshot, now = Date.now()) { sweep(now); m.set(key(session), { snapshot, receivedAt: now }); },
    get(session, now = Date.now()) { const v = m.get(key(session)); return v && now - v.receivedAt <= ttlMs ? v : null; },
    size: () => m.size,
  };
}
module.exports = { createStore };
