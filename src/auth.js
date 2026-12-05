/*
 * UniConnect — sessions MySQL, CSRF, utilisateur connecté, « Se souvenir de moi », anti-force brute.
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { q, withTx } from './db.js';
import { abort, clientIp, invalid, isHttps } from './http.js';

export const SESSION_COOKIE = 'uniconnect_sid';
export const REMEMBER_COOKIE = 'uniconnect_remember';
export const SESSION_HOURS = 24;
export const REMEMBER_DAYS = 30;
const BCRYPT_COST = 10;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('compte-inexistant', BCRYPT_COST);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function cookieOptions(req, maxAgeMs = undefined) {
  const opts = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
  };
  if (maxAgeMs !== undefined) {
    opts.maxAge = maxAgeMs;
  }
  return opts;
}

function setUniqueCookie(res, name, value, opts) {
  const existing = res.getHeader('Set-Cookie');
  if (Array.isArray(existing)) {
    res.setHeader(
      'Set-Cookie',
      existing.filter((header) => !String(header).startsWith(`${name}=`)),
    );
  } else if (typeof existing === 'string' && existing.startsWith(`${name}=`)) {
    res.removeHeader('Set-Cookie');
  }
  res.cookie(name, value, opts);
}

async function persistSession(sid, data) {
  await q(
    'REPLACE INTO sessions (sid, data, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR))',
    [sid, JSON.stringify(data), SESSION_HOURS],
  );
}

/** Middleware de session stockée en base MySQL, monté sur /api. */
export async function sessionMiddleware(req, res, next) {
  try {
    const rawSid = String(req.cookies?.[SESSION_COOKIE] || '');
    let sid = /^[a-f0-9]{64}$/.test(rawSid) ? rawSid : null;
    let sessionData = null;

    if (sid) {
      const [rows] = await q(
        'SELECT data FROM sessions WHERE sid = ? AND expires_at > UTC_TIMESTAMP()',
        [sid],
      );
      if (rows.length > 0) {
        try {
          sessionData = JSON.parse(rows[0].data);
        } catch {
          sessionData = null;
        }
      }
    }

    if (!sid || !sessionData || typeof sessionData !== 'object') {
      sid = crypto.randomBytes(32).toString('hex');
      sessionData = { csrf: crypto.randomBytes(32).toString('hex') };
      await persistSession(sid, sessionData);
      setUniqueCookie(res, SESSION_COOKIE, sid, cookieOptions(req));
    } else if (!sessionData.csrf) {
      sessionData.csrf = crypto.randomBytes(32).toString('hex');
      await persistSession(sid, sessionData);
    }

    req.sessionId = sid;
    req.session = sessionData;

    if (crypto.randomInt(1, 51) === 1) {
      q('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP()').catch(() => {});
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function regenerateSession(req, res, nextData) {
  const oldSid = req.sessionId;
  const newSid = crypto.randomBytes(32).toString('hex');
  const data = { csrf: req.session?.csrf || crypto.randomBytes(32).toString('hex'), ...nextData };
  await persistSession(newSid, data);
  if (oldSid) {
    await q('DELETE FROM sessions WHERE sid = ?', [oldSid]).catch(() => {});
  }
  req.sessionId = newSid;
  req.session = data;
  setUniqueCookie(res, SESSION_COOKIE, newSid, cookieOptions(req));
}

export async function saveSession(req) {
  if (req.sessionId && req.session) {
    await persistSession(req.sessionId, req.session);
  }
}

export function csrfToken(req) {
  return req.session?.csrf || '';
}

/** Toute requête qui modifie des données doit renvoyer le jeton dans X-CSRF-Token. */
export function verifyCsrf(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
    return next();
  }
  const token = String(req.get('x-csrf-token') || '');
  const expected = csrfToken(req);
  if (!token || !expected || !timingSafeHexEqual(token, expected)) {
    return next(abortStatus(419, 'Votre session a expiré. Rechargez la page puis réessayez.'));
  }
  return next();
}

function abortStatus(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export async function findUser(id) {
  const [rows] = await q('SELECT * FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

export function isStaff(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'moderator'));
}

async function issueRememberToken(req, res, userId, conn = null) {
  const selector = crypto.randomBytes(12).toString('hex');
  const validator = crypto.randomBytes(32).toString('hex');
  await q(
    'INSERT INTO remember_tokens (user_id, selector, validator_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY))',
    [userId, selector, sha256(validator), REMEMBER_DAYS],
    conn,
  );
  res.cookie(REMEMBER_COOKIE, `${selector}:${validator}`, cookieOptions(req, REMEMBER_DAYS * 86400 * 1000));
}

export async function clearRememberCookie(req, res) {
  const raw = String(req.cookies?.[REMEMBER_COOKIE] || '');
  if (raw !== '') {
    const selector = raw.split(':')[0];
    if (selector) {
      await q('DELETE FROM remember_tokens WHERE selector = ?', [selector]).catch(() => {});
    }
    res.clearCookie(REMEMBER_COOKIE, cookieOptions(req));
  }
}

/**
 * Reconnecte l'utilisateur depuis le cookie « Se souvenir de moi ».
 * Gère la rotation avec une fenêtre de grâce de 15 s pour éviter qu'une requête parallèle
 * n'invalide la session tout juste renouvelée, et révoque tous les jetons en cas de rejeu tardif.
 */
async function loginFromRememberCookie(req, res) {
  const raw = String(req.cookies?.[REMEMBER_COOKIE] || '');
  const match = raw.match(/^([a-f0-9]{24}):([a-f0-9]{64})$/);
  if (!match) return null;

  const [, selector, validator] = match;
  const validatorHash = sha256(validator);

  const result = await withTx(async (conn) => {
    const [rows] = await q(
      `SELECT r.*, u.status AS user_status,
              TIMESTAMPDIFF(SECOND, r.used_at, UTC_TIMESTAMP()) AS used_age
       FROM remember_tokens r
       JOIN users u ON u.id = r.user_id
       WHERE r.selector = ? AND r.expires_at > UTC_TIMESTAMP()
       FOR UPDATE`,
      [selector],
      conn,
    );
    const token = rows[0];
    if (!token || !timingSafeHexEqual(token.validator_hash, validatorHash)) {
      return { action: 'clear', userId: null };
    }
    if (token.user_status !== 'validated') {
      await q('DELETE FROM remember_tokens WHERE id = ?', [token.id], conn);
      return { action: 'clear', userId: null };
    }
    if (token.used_at !== null) {
      if (Number(token.used_age) <= 15) {
        return { action: 'grace', userId: Number(token.user_id) };
      }
      // Jeton déjà utilisé hors fenêtre de grâce : probable vol de cookie -> révocation globale
      await q('DELETE FROM remember_tokens WHERE user_id = ?', [token.user_id], conn);
      return { action: 'clear', userId: null };
    }

    await q('UPDATE remember_tokens SET used_at = UTC_TIMESTAMP() WHERE id = ?', [token.id], conn);
    return { action: 'rotate', userId: Number(token.user_id) };
  });

  if (result.action === 'clear') {
    await clearRememberCookie(req, res);
    return null;
  }
  if (result.action === 'rotate') {
    await issueRememberToken(req, res, result.userId);
    if (crypto.randomInt(1, 25) === 1) {
      q(
        'DELETE FROM remember_tokens WHERE expires_at < UTC_TIMESTAMP() OR (used_at IS NOT NULL AND used_at < UTC_TIMESTAMP() - INTERVAL 1 MINUTE)',
      ).catch(() => {});
    }
  }

  await regenerateSession(req, res, { userId: result.userId });
  return result.userId;
}

/** Utilisateur connecté (compte validé uniquement) ou null. */
export async function currentUser(req, res) {
  if (!Object.hasOwn(req, '_currentUser')) {
    req._currentUser = null;
    let userId = req.session?.userId ? Number(req.session.userId) : null;
    if (!userId && res) {
      userId = await loginFromRememberCookie(req, res);
    }
    if (userId) {
      const user = await findUser(userId);
      if (user && user.status === 'validated') {
        req._currentUser = user;
      } else if (req.session?.userId) {
        delete req.session.userId;
        await saveSession(req);
      }
    }
  }
  return req._currentUser;
}

export async function requireUser(req, res) {
  const user = await currentUser(req, res);
  if (!user) {
    abort(401, 'Veuillez vous connecter pour continuer.');
  }
  return user;
}

export function requireAuth(req, res, next) {
  requireUser(req, res).then(() => next(), next);
}

export async function requireRole(req, res, ...roles) {
  const user = await requireUser(req, res);
  if (!roles.includes(user.role)) {
    abort(403, "Vous n'avez pas les droits nécessaires pour cette action.");
  }
  return user;
}

export async function loginUser(req, res, user, remember) {
  await regenerateSession(req, res, {
    userId: Number(user.id),
    csrf: crypto.randomBytes(32).toString('hex'),
  });
  await q('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [user.id]);
  if (remember) {
    await issueRememberToken(req, res, Number(user.id));
  }
  req._currentUser = await findUser(Number(user.id));
}

export async function logoutUser(req, res) {
  await clearRememberCookie(req, res);
  await regenerateSession(req, res, {
    csrf: crypto.randomBytes(32).toString('hex'),
  });
  req._currentUser = null;
}

/** Bloque après trop d'échecs : 10 par adresse e-mail ou 30 par IP en 15 minutes. */
export async function assertNotThrottled(req, email) {
  const [[emailRow]] = await q(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE email = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 15 MINUTE',
    [email],
  );
  const [[ipRow]] = await q(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 15 MINUTE',
    [clientIp(req)],
  );
  if (Number(emailRow.c) >= 10 || Number(ipRow.c) >= 30) {
    abort(429, 'Trop de tentatives de connexion. Patientez 15 minutes avant de réessayer.');
  }
}

export async function recordFailedLogin(req, email) {
  await q('INSERT INTO login_attempts (email, ip) VALUES (?, ?)', [email, clientIp(req)]);
  if (crypto.randomInt(1, 51) === 1) {
    q('DELETE FROM login_attempts WHERE created_at < UTC_TIMESTAMP() - INTERVAL 1 DAY').catch(() => {});
  }
}

/** Règles communes des mots de passe. */
export function validateNewPassword(password, confirm, field = 'password') {
  if (Array.from(password).length < 8) {
    invalid(field, 'Le mot de passe doit contenir au moins 8 caractères.');
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    invalid(field, 'Le mot de passe ne doit pas dépasser 72 caractères.');
  }
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) {
    invalid(field, 'Le mot de passe doit contenir au moins une lettre et un chiffre.');
  }
  if (password !== confirm) {
    invalid('confirmPassword', 'Les mots de passe ne correspondent pas.');
  }
}

export async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

export async function verifyPassword(password, hash) {
  if (!hash) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return bcrypt.compare(password, hash);
}

export function passwordNeedsRehash(hash) {
  if (!hash || typeof hash !== 'string') return true;
  if (hash.startsWith('$2y$')) return true;
  const cost = bcrypt.getRounds(hash);
  return !Number.isFinite(cost) || cost < BCRYPT_COST;
}
