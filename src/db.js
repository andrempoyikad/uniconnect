/*
 * UniConnect — pool MySQL (mysql2/promise) en UTC avec chaînes DATETIME brutes.
 */
import mysql from 'mysql2/promise';
import { config } from './config.js';

let pool = null;

export function db() {
  if (!pool) {
    const c = config('db');
    pool = mysql.createPool({
      host: c.host,
      port: Number(c.port || 3306),
      database: c.name,
      user: c.user,
      password: c.pass ?? '',
      charset: 'utf8mb4',
      timezone: '+00:00',
      dateStrings: true,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    });
  }
  return pool;
}

/** Exécute une requête SQL paramétrée et renvoie [rows, fields]. */
export async function q(sql, params = [], conn = null) {
  const executor = conn || db();
  return executor.query(sql, params);
}

/** Exécute une fonction dans une transaction MySQL. */
export async function withTx(fn) {
  const conn = await db().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

/** Fabrique « ?, ?, ? » pour une clause IN. */
export function placeholders(values) {
  return Array.from({ length: values.length }, () => '?').join(', ');
}

export async function closeDb() {
  if (pool) {
    const closing = pool;
    pool = null;
    await closing.end();
  }
}
