'use strict';
const crypto = require('crypto');
const { HttpError } = require('./util');

const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const HOSPITAL_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

function createAuth(cfg, clock = () => Date.now()) {
  function issue({ sid, role, hid }, now = clock()) {
    const payload = b64(JSON.stringify({ sid: sid || crypto.randomUUID(), role, hid, exp: now + cfg.sessionTtlMs }));
    return `${payload}.${sign(cfg.tokenSecret, payload)}`;
  }
  function verify(token, now = clock()) {
    if (typeof token !== 'string' || token.length > 600) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !safeEq(sig, sign(cfg.tokenSecret, payload))) return null;
    try {
      const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!p || p.exp < now || !['viewer', 'staff'].includes(p.role) || !HOSPITAL_ID.test(p.hid)) return null;
      return p;
    } catch { return null; }
  }
  /** Express middleware. `roles` limits which server-verified roles may continue. */
  function require_(roles) {
    return (req, _res, next) => {
      const h = req.headers.authorization || '';
      const p = h.startsWith('Bearer ') ? verify(h.slice(7).trim()) : null;
      if (!p) return next(new HttpError(401, 'unauthenticated', 'Please sign in again.'));
      if (roles && !roles.includes(p.role)) return next(new HttpError(403, 'forbidden', 'This feature is available to hospital staff only.'));
      req.session = p;
      next();
    };
  }
  function login({ role, code, hospitalId }) {
    if (!HOSPITAL_ID.test(String(hospitalId || ''))) throw new HttpError(400, 'bad_hospital', 'Unknown hospital id.');
    if (role === 'staff') {
      if (!safeEq(String(code || ''), cfg.staffCode)) throw new HttpError(401, 'bad_code', 'Invalid access code.');
      return issue({ role: 'staff', hid: hospitalId });
    }
    if (role === 'viewer') return issue({ role: 'viewer', hid: hospitalId });
    throw new HttpError(400, 'bad_role', 'Role must be viewer or staff.');
  }
  function switchHospital(session, hospitalId) {
    if (!HOSPITAL_ID.test(String(hospitalId || ''))) throw new HttpError(400, 'bad_hospital', 'Unknown hospital id.');
    return issue({ sid: session.sid, role: session.role, hid: hospitalId });
  }
  return { issue, verify, require: require_, login, switchHospital, HOSPITAL_ID };
}
module.exports = { createAuth, HOSPITAL_ID };
