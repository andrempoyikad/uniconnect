/*
 * UniConnect — installation de la base de données en ligne de commande.
 *
 *   node database/install.js
 *
 * 1. crée la base de données indiquée dans config/config.js (si elle n'existe pas) ;
 * 2. crée les tables (database/schema.sql) et applique les migrations éventuelles ;
 * 3. crée le premier compte administrateur s'il n'en existe aucun.
 *
 * Options non interactives :
 *   --admin-email=... --admin-password=... --admin-first-name=... --admin-last-name=...
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { APP_ROOT, config } from '../src/config.js';
import { closeDb, db, q } from '../src/db.js';
import { isValidEmail } from '../src/http.js';

function parseArgs(argv) {
  const opts = {};
  for (const arg of argv.slice(2)) {
    const match = arg.match(/^--(admin-email|admin-password|admin-first-name|admin-last-name)=(.*)$/);
    if (match) {
      opts[match[1]] = match[2];
    }
  }
  return opts;
}

function isStrongPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    Buffer.byteLength(password, 'utf8') <= 72 &&
    /\p{L}/u.test(password) &&
    /\d/.test(password)
  );
}

async function ask(rl, question, required = true) {
  while (true) {
    const answer = (await rl.question(`${question} `)).trim();
    if (!required || answer !== '') {
      return answer;
    }
  }
}

async function ensureColumn(dbName, table, column, definition) {
  const [rows] = await q(
    'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [dbName, table, column],
  );
  if (rows.length === 0) {
    await db().query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const c = config('db');

  if (!/^[A-Za-z0-9_]+$/.test(c.name || '')) {
    console.error(`Nom de base de données invalide : ${c.name}`);
    process.exit(1);
  }

  let server;
  try {
    server = await mysql.createConnection({
      host: c.host,
      port: Number(c.port || 3306),
      user: c.user,
      password: c.pass ?? '',
      charset: 'utf8mb4',
    });
  } catch (err) {
    console.error(
      `Connexion à MySQL impossible : ${err.message}\nVérifiez que MySQL est démarré et les identifiants de config/config.js.`,
    );
    process.exit(1);
  }

  try {
    await server.query(
      `CREATE DATABASE IF NOT EXISTS \`${c.name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    console.log(`✔ Base de données « ${c.name} » prête.`);
  } finally {
    await server.end();
  }

  const schemaPath = path.join(APP_ROOT, 'database', 'schema.sql');
  const rawSchema = await fs.readFile(schemaPath, 'utf8');
  const cleaned = rawSchema.replace(/^\s*--.*$/gm, '');
  const statements = cleaned
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await db().query(statement);
  }

  // Migration douce si la base provient d'une ancienne installation PHP
  await ensureColumn(c.name, 'remember_tokens', 'used_at', 'DATETIME NULL');

  // Synchronise shares_count si post_shares vient d'être créée sur une base existante
  console.log('✔ Tables prêtes.');

  const [adminCountRows] = await q("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'");
  if (Number(adminCountRows[0].c) > 0) {
    console.log('✔ Un administrateur existe déjà : aucune création de compte.');
    console.log('Installation terminée.');
    await closeDb();
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    console.log('');
    console.log('Création du compte administrateur');

    const firstName = options['admin-first-name'] || (await ask(rl, 'Prénom :'));
    const lastName = options['admin-last-name'] || (await ask(rl, 'Nom :'));

    let email = (options['admin-email'] || '').trim().toLowerCase();
    while (!isValidEmail(email)) {
      if (email !== '') {
        console.log('  Adresse e-mail invalide.');
      }
      email = (await ask(rl, 'Adresse e-mail :')).toLowerCase();
    }

    let password = options['admin-password'] || '';
    while (!isStrongPassword(password)) {
      if (password !== '') {
        console.log('  Mot de passe trop faible.');
      }
      password = await rl.question('Mot de passe (8 caractères min., lettres et chiffres) : ');
    }

    let username = email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9._]+/g, '')
      .slice(0, 25);
    if (username.length < 3) {
      username = 'admin';
    }
    const [existing] = await q('SELECT 1 FROM users WHERE username = ?', [username]);
    if (existing.length > 0) {
      username += crypto.randomInt(10, 99);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await q(
      `INSERT INTO users (first_name, last_name, username, email, password_hash, role, status, validated_at)
       VALUES (?, ?, ?, ?, ?, 'admin', 'validated', UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE role = 'admin', status = 'validated', password_hash = VALUES(password_hash)`,
      [firstName, lastName, username, email, passwordHash],
    );

    console.log(`✔ Administrateur créé : ${email}`);
    console.log('Installation terminée. Connectez-vous sur login.html?admin=1');
  } finally {
    rl.close();
    await closeDb();
  }
}

main().catch(async (err) => {
  console.error(err);
  await closeDb().catch(() => {});
  process.exit(1);
});
