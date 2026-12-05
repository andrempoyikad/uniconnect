/*
 * UniConnect — outils HTTP, validation d'entrées et gestion des erreurs.
 */

export class HttpError extends Error {
  constructor(status, message, fields = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.fields = fields;
  }
}

export function abort(status, message, fields = null) {
  throw new HttpError(status, message, fields);
}

export function invalid(field, message) {
  abort(422, message, { [field]: message });
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function sendJson(res, data, status = 200) {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.json(data);
}

export function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 190;
}

/** Chaîne nettoyée (trim, sans caractère nul) avec longueur maximale. */
export function inputString(body, key, maxLength = 0, label = '') {
  const raw = body && typeof body === 'object' ? body[key] : '';
  const str = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  const cleaned = str.replace(/\0/g, '').trim();
  if (maxLength > 0 && Array.from(cleaned).length > maxLength) {
    invalid(key, `« ${label || key} » ne doit pas dépasser ${maxLength} caractères.`);
  }
  return cleaned;
}

/** Mot de passe brut (jamais « trimé »). */
export function inputPassword(body, key) {
  const raw = body && typeof body === 'object' ? body[key] : '';
  return typeof raw === 'string' ? raw : '';
}

export function inputBool(body, key) {
  const raw = body && typeof body === 'object' ? body[key] : false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw === 1;
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    return norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes';
  }
  return false;
}

export function queryParam(req, key, maxLength = 200) {
  const raw = req.query ? req.query[key] : '';
  if (typeof raw !== 'string') return '';
  return Array.from(raw.trim()).slice(0, maxLength).join('');
}

export function queryInt(req, key, defaultVal, min = 1, max = 100) {
  const raw = req.query ? req.query[key] : undefined;
  if (raw === undefined || raw === '') return defaultVal;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return defaultVal;
  return Math.max(min, Math.min(max, parsed));
}

/** Date MySQL (UTC) → ISO 8601. */
export function iso(datetime) {
  if (!datetime) return null;
  if (datetime instanceof Date) {
    return datetime.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  const str = String(datetime).trim();
  if (!str) return null;
  if (str.endsWith('Z') || str.includes('T')) return str;
  return `${str.replace(' ', 'T')}Z`;
}

export function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || '').slice(0, 45);
}

export function isHttps(req) {
  return Boolean(req.secure || req.get('x-forwarded-proto') === 'https');
}
