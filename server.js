/*
 * UniConnect — serveur HTTP Node.js (Express + MySQL).
 * Sert les pages HTML publiques, les ressources statiques (/assets, /uploads) et l'API JSON (/api).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import multer from 'multer';
import { sessionMiddleware, verifyCsrf } from './src/auth.js';
import { APP_ROOT, config } from './src/config.js';
import { closeDb } from './src/db.js';
import { HttpError, sendJson } from './src/http.js';
import { authRouter } from './routes/auth.js';
import { postsRouter } from './routes/posts.js';
import { usersRouter } from './routes/users.js';
import { socialRouter } from './routes/social.js';
import { adminRouter } from './routes/admin.js';

const PUBLIC_PAGES = new Set([
  'index.html',
  'login.html',
  'register.html',
  'reset-password.html',
  'dashboard.html',
  'discover.html',
  'profile.html',
  'admin.html',
]);

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config('app.trustProxy', false)) {
    app.set('trust proxy', 1);
  }

  // En-têtes de sécurité communs
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // Fichiers statiques publics uniquement (config/, src/, routes/, database/ restent inaccessibles)
  app.use(
    '/assets',
    express.static(path.join(APP_ROOT, 'assets'), {
      dotfiles: 'deny',
      index: false,
      maxAge: '1h',
    }),
  );

  app.use(
    '/uploads',
    (_req, res, next) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
      next();
    },
    express.static(path.join(APP_ROOT, 'uploads'), {
      dotfiles: 'deny',
      index: false,
      maxAge: '1d',
    }),
  );

  // Pages HTML autorisées
  app.get('/', (_req, res) => {
    res.sendFile(path.join(APP_ROOT, 'index.html'));
  });
  app.get('/:page([a-z-]+\\.html)', (req, res, next) => {
    if (!PUBLIC_PAGES.has(req.params.page)) {
      return next();
    }
    res.sendFile(path.join(APP_ROOT, req.params.page));
  });

  // API JSON (/api/...)
  const api = express.Router();
  api.use(cookieParser());
  api.use(express.json({ limit: '1mb' }));
  api.use(express.urlencoded({ extended: false, limit: '1mb' }));
  api.use(sessionMiddleware);
  api.use(verifyCsrf);

  api.use(authRouter);
  api.use(postsRouter);
  api.use(usersRouter);
  api.use(socialRouter);
  api.use(adminRouter);

  api.use((_req, res) => {
    sendJson(res, { error: 'Ressource introuvable.' }, 404);
  });

  // Gestion centralisée des erreurs API (HttpError, Multer, JSON invalide, MySQL, inattendues)
  api.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      const payload = { error: err.message };
      if (err.fields) payload.fields = err.fields;
      sendJson(res, payload, err.status);
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        sendJson(res, { error: 'Le fichier envoyé dépasse la taille maximale autorisée par le serveur.' }, 413);
        return;
      }
      sendJson(res, { error: "L'envoi du fichier a échoué. Réessayez." }, 400);
      return;
    }
    if (err && err.type === 'entity.parse.failed') {
      sendJson(res, { error: 'Corps de requête JSON invalide.' }, 400);
      return;
    }
    if (err && err.status === 419) {
      sendJson(res, { error: err.message }, 419);
      return;
    }
    if (err && (err.sqlState || (typeof err.code === 'string' && err.code.startsWith('ER_')) || err.code === 'ECONNREFUSED')) {
      console.error('[UniConnect DB]', err.message);
      sendJson(
        res,
        {
          error: config('app.debug')
            ? err.message
            : 'La base de données est indisponible. Réessayez dans un instant.',
        },
        500,
      );
      return;
    }
    console.error('[UniConnect]', err);
    sendJson(res, { error: config('app.debug') ? err.message : 'Erreur interne du serveur.' }, 500);
  });

  app.use('/api', api);

  // Toute autre URL renvoie 404 sans exposer de fichiers internes
  app.use((_req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('Page introuvable.');
  });

  return app;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const port = Number(config('app.port', 8000));
  const host = String(config('app.host', '0.0.0.0'));
  const app = createApp();
  const server = app.listen(port, host, () => {
    console.log(`UniConnect démarré sur ${config('app.url', `http://localhost:${port}`)} (écoute ${host}:${port})`);
  });

  const shutdown = async () => {
    server.close();
    await closeDb().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
