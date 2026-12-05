import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.js';
import { closeDb } from '../src/db.js';

let server;
let baseUrl;

test.before(async () => {
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
});

test('sert toutes les pages HTML publiques et les assets avec en-têtes de sécurité', async () => {
  const pages = [
    '/',
    '/index.html',
    '/login.html',
    '/register.html',
    '/reset-password.html',
    '/dashboard.html',
    '/discover.html',
    '/profile.html',
    '/admin.html',
  ];

  for (const page of pages) {
    const res = await fetch(`${baseUrl}${page}`);
    assert.equal(res.status, 200, `${page} doit répondre 200`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    const html = await res.text();
    assert.match(html, /<!DOCTYPE html>/i);
  }

  const js = await fetch(`${baseUrl}/assets/js/main.js`);
  assert.equal(js.status, 200);
  const mainCode = await js.text();
  assert.ok(mainCode.includes("const API_BASE = 'api';"));
  assert.ok(!mainCode.includes('api/index.php'));
});

test('bloque tout accès HTTP aux fichiers internes et sensibles', async () => {
  const forbiddenPaths = [
    '/config/config.js',
    '/config/config.example.js',
    '/package.json',
    '/package-lock.json',
    '/server.js',
    '/src/auth.js',
    '/src/db.js',
    '/routes/admin.js',
    '/database/schema.sql',
    '/database/install.js',
    '/uploads/.gitkeep',
    '/.gitignore',
  ];

  for (const p of forbiddenPaths) {
    const res = await fetch(`${baseUrl}${p}`);
    assert.equal(res.status, 404, `${p} ne doit jamais être exposé`);
  }
});

test('renvoie une erreur JSON propre si la base est indisponible ou la route absente', async () => {
  const res = await fetch(`${baseUrl}/api/auth/me`, { headers: { Accept: 'application/json' } });
  // Si MySQL tourne localement on reçoit 200 JSON, sinon 500 JSON propre (jamais crash/HTML)
  assert.ok([200, 500].includes(res.status));
  const ct = res.headers.get('content-type') || '';
  assert.match(ct, /application\/json/i);
  const body = await res.json();
  assert.equal(typeof body, 'object');

  const notFoundPage = await fetch(`${baseUrl}/inexistant.html`);
  assert.equal(notFoundPage.status, 404);
});
