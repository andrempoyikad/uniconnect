/*
 * UniConnect — chargement de la configuration applicative.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');

const configPath = path.join(APP_ROOT, 'config', 'config.js');
if (!fs.existsSync(configPath)) {
  console.error('Configuration manquante : copiez config/config.example.js vers config/config.js.');
  process.exit(1);
}

const loaded = await import(pathToFileURL(configPath).href);
const rawConfig = loaded.default;

/** Lit une valeur de configuration avec la notation pointée : config('db.host'). */
export function config(key, defaultValue = null) {
  let value = rawConfig;
  for (const part of String(key).split('.')) {
    if (value === null || typeof value !== 'object' || !(part in value)) {
      return defaultValue;
    }
    value = value[part];
  }
  return value;
}

/** URL publique du site (config app.url, sinon déduite de la requête). */
export function appUrl(req = null) {
  const configured = String(config('app.url', '') || '').replace(/\/+$/, '');
  if (configured !== '') {
    return configured;
  }
  if (!req) {
    return `http://localhost:${Number(config('app.port', 8000))}`;
  }
  const proto = req.secure || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const host = req.get('host') || 'localhost';
  return `${proto}://${host}`;
}
