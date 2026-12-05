/*
 * UniConnect — paramètres de la plateforme (table platform_settings), modifiables dans admin.html.
 */
import { db, q } from './db.js';
import { invalid } from './http.js';

export const SETTINGS_DEFAULTS = {
  siteName: 'UniConnect',
  contactEmail: '',
  contactPhone: '',
  contactAddress: '',
  openingHours: '',
  openRegistration: true,
  approvalRequired: true,
  autoModeration: false,
  bannedWords: '',
  maxImageSize: 5,
  defaultRole: 'student',
};

let cachedSettings = null;

export async function settings() {
  if (!cachedSettings) {
    const values = { ...SETTINGS_DEFAULTS };
    const [rows] = await q('SELECT name, value FROM platform_settings');
    for (const row of rows) {
      if (Object.hasOwn(SETTINGS_DEFAULTS, row.name)) {
        try {
          values[row.name] = JSON.parse(row.value);
        } catch {
          values[row.name] = SETTINGS_DEFAULTS[row.name];
        }
      }
    }
    cachedSettings = values;
  }
  return cachedSettings;
}

export async function setting(key) {
  const all = await settings();
  return Object.hasOwn(all, key) ? all[key] : SETTINGS_DEFAULTS[key] ?? null;
}

export async function saveSettings(values) {
  const conn = await db().getConnection();
  try {
    await conn.beginTransaction();
    for (const [name, value] of Object.entries(values)) {
      if (Object.hasOwn(SETTINGS_DEFAULTS, name)) {
        await conn.query('REPLACE INTO platform_settings (name, value) VALUES (?, ?)', [
          name,
          JSON.stringify(value),
        ]);
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  cachedSettings = null;
}

export function clearSettingsCache() {
  cachedSettings = null;
}

/** Taille maximale d'une image envoyée, en octets. */
export async function maxImageBytes() {
  const mb = Math.max(1, Number(await setting('maxImageSize')) || 5);
  return mb * 1024 * 1024;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Renvoie le premier mot interdit trouvé dans le texte (ou null). */
export function matchBannedWord(text, bannedWordsRaw, autoModeration) {
  if (!autoModeration || !text) return null;
  const lines = String(bannedWordsRaw || '').split(/\r?\n/u);
  for (const rawWord of lines) {
    const word = rawWord.trim();
    if (!word) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`, 'iu');
    if (re.test(text)) {
      return word;
    }
  }
  return null;
}

export async function findBannedWord(text) {
  const s = await settings();
  return matchBannedWord(text, s.bannedWords, Boolean(s.autoModeration));
}

export async function assertCleanText(field, text) {
  if ((await findBannedWord(text)) !== null) {
    invalid(field, "Votre texte contient un mot interdit par la charte d'UniConnect. Merci de le reformuler.");
  }
}
