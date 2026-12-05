/*
 * Routes d'authentification : session courante, inscription, connexion, déconnexion,
 * mot de passe oublié / réinitialisation / changement.
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import {
  assertNotThrottled,
  csrfToken,
  currentUser,
  findUser,
  hashPassword,
  loginUser,
  logoutUser,
  passwordNeedsRehash,
  recordFailedLogin,
  regenerateSession,
  requireUser,
  validateNewPassword,
  verifyPassword,
} from '../src/auth.js';
import { appUrl } from '../src/config.js';
import { q } from '../src/db.js';
import { abort, asyncHandler, inputBool, inputPassword, inputString, invalid, isValidEmail } from '../src/http.js';
import { mailEnabled, sendMail } from '../src/mail.js';
import { followingIds, notify, presentUser } from '../src/present.js';
import { setting } from '../src/settings.js';

export const authRouter = Router();

export async function siteInfo() {
  return {
    name: await setting('siteName'),
    contactEmail: await setting('contactEmail'),
    contactPhone: await setting('contactPhone'),
    contactAddress: await setting('contactAddress'),
    openingHours: await setting('openingHours'),
    openRegistration: Boolean(await setting('openRegistration')),
    maxImageSize: Number(await setting('maxImageSize')),
    mailEnabled: mailEnabled(),
  };
}

export async function sessionPayload(req, res) {
  const user = await currentUser(req, res);
  return {
    user: user ? presentUser(user, user) : null,
    followingIds: user ? await followingIds(Number(user.id)) : [],
    csrf: csrfToken(req),
    site: await siteInfo(),
  };
}

/** Identifiant unique dérivé de l'adresse e-mail, garanti <= 30 caractères. */
async function uniqueUsername(email) {
  const local = String(email.split('@')[0] || '').replace(/[^a-z0-9._]+/gi, '').toLowerCase();
  let base = local.replace(/^[._]+|[._]+$/g, '').slice(0, 22);
  if (base.length < 3) {
    base = 'etudiant';
  }
  let candidate = base;
  for (let i = 2; ; i++) {
    const [rows] = await q('SELECT 1 FROM users WHERE username = ?', [candidate]);
    if (rows.length === 0) return candidate;
    const suffix = String(i);
    candidate = `${base.slice(0, 30 - suffix.length)}${suffix}`;
  }
}

authRouter.get(
  '/auth/me',
  asyncHandler(async (req, res) => {
    res.json(await sessionPayload(req, res));
  }),
);

authRouter.post(
  '/auth/register',
  asyncHandler(async (req, res) => {
    if (await currentUser(req, res)) {
      abort(400, 'Vous êtes déjà connecté.');
    }
    if (!(await setting('openRegistration'))) {
      abort(403, 'Les inscriptions sont actuellement fermées.');
    }

    const fullName = inputString(req.body, 'fullName', 121, 'Nom complet').replace(/\s+/gu, ' ');
    const email = inputString(req.body, 'email', 190, 'Adresse e-mail').toLowerCase();
    const password = inputPassword(req.body, 'password');

    const spaceIdx = fullName.indexOf(' ');
    const firstName = spaceIdx > 0 ? fullName.slice(0, spaceIdx) : '';
    const lastName = spaceIdx > 0 ? fullName.slice(spaceIdx + 1).trim() : '';
    if (!firstName || !lastName) {
      invalid('fullName', 'Indiquez votre prénom et votre nom.');
    }
    if (Array.from(firstName).length > 60 || Array.from(lastName).length > 60) {
      invalid('fullName', 'Le prénom et le nom ne doivent pas dépasser 60 caractères chacun.');
    }
    if (!isValidEmail(email)) {
      invalid('email', 'Veuillez saisir une adresse e-mail valide.');
    }

    validateNewPassword(password, inputPassword(req.body, 'confirmPassword'));

    if (!inputBool(req.body, 'terms')) {
      invalid('terms', "Vous devez accepter les conditions d'utilisation pour créer un compte.");
    }
    const [existing] = await q('SELECT 1 FROM users WHERE email = ?', [email]);
    if (existing.length > 0) {
      invalid('email', 'Un compte existe déjà avec cette adresse e-mail.');
    }

    const approvalRequired = Boolean(await setting('approvalRequired'));
    const status = approvalRequired ? 'pending' : 'validated';
    const role = (await setting('defaultRole')) === 'moderator' ? 'moderator' : 'student';
    const username = await uniqueUsername(email);
    const passwordHash = await hashPassword(password);

    const [result] = await q(
      `INSERT INTO users (first_name, last_name, username, email, password_hash, role, status, validated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, IF(? = 'validated', UTC_TIMESTAMP(), NULL))`,
      [firstName, lastName, username, email, passwordHash, role, status, status],
    );
    const userId = Number(result.insertId);
    await notify(userId, 'welcome', null, null, req);

    if (status === 'pending') {
      res.json({
        status: 'pending',
        message: 'Votre compte a été créé. Un administrateur doit le valider avant votre première connexion.',
      });
      return;
    }

    const created = await findUser(userId);
    await loginUser(req, res, created, false);
    res.json({ status: 'validated', ...(await sessionPayload(req, res)) });
  }),
);

authRouter.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const email = inputString(req.body, 'email', 190).toLowerCase();
    const password = inputPassword(req.body, 'password');
    if (email === '' || password === '') {
      abort(422, 'Saisissez votre adresse e-mail et votre mot de passe.');
    }
    await assertNotThrottled(req, email);

    const [rows] = await q('SELECT * FROM users WHERE email = ?', [email]);
    const user = rows[0] || null;
    const valid = await verifyPassword(password, user?.password_hash || null);

    if (!user || !valid) {
      await recordFailedLogin(req, email);
      abort(401, 'Adresse e-mail ou mot de passe incorrect.');
    }
    if (user.status === 'pending') {
      abort(403, 'Votre compte est en attente de validation par un administrateur.');
    }
    if (user.status === 'rejected') {
      abort(403, "Votre inscription n'a pas été acceptée. Contactez l'équipe UniConnect pour en savoir plus.");
    }

    if (passwordNeedsRehash(user.password_hash)) {
      await q('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), user.id]);
    }
    await q('DELETE FROM login_attempts WHERE email = ?', [email]);
    await loginUser(req, res, user, inputBool(req.body, 'remember'));
    res.json(await sessionPayload(req, res));
  }),
);

authRouter.post(
  '/auth/logout',
  asyncHandler(async (req, res) => {
    await logoutUser(req, res);
    res.json(await sessionPayload(req, res));
  }),
);

authRouter.post(
  '/auth/forgot',
  asyncHandler(async (req, res) => {
    const email = inputString(req.body, 'email', 190).toLowerCase();
    if (!isValidEmail(email)) {
      invalid('email', 'Veuillez saisir une adresse e-mail valide.');
    }
    if (!mailEnabled()) {
      abort(503, "L'envoi d'e-mails n'est pas configuré sur ce serveur. Contactez un administrateur.");
    }

    const [rows] = await q("SELECT * FROM users WHERE email = ? AND status = 'validated'", [email]);
    const user = rows[0] || null;
    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await q('DELETE FROM password_resets WHERE user_id = ?', [user.id]);
      await q(
        'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 1 HOUR)',
        [user.id, tokenHash],
      );
      const site = String(await setting('siteName'));
      await sendMail(
        user.email,
        `${site} — réinitialisation de votre mot de passe`,
        `Bonjour ${user.first_name},\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure) :\n` +
          `${appUrl(req)}/reset-password.html?token=${token}\n\n` +
          "Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail : votre mot de passe actuel reste valable.",
      );
    }

    res.json({
      message: 'Si un compte existe pour cette adresse, un e-mail de réinitialisation vient de vous être envoyé.',
    });
  }),
);

authRouter.post(
  '/auth/reset',
  asyncHandler(async (req, res) => {
    const token = inputString(req.body, 'token', 64);
    const password = inputPassword(req.body, 'password');

    let reset = null;
    if (/^[a-f0-9]{64}$/.test(token)) {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const [rows] = await q(
        'SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()',
        [tokenHash],
      );
      reset = rows[0] || null;
    }

    if (!reset) {
      abort(400, 'Ce lien de réinitialisation est invalide ou a expiré. Faites une nouvelle demande.');
    }

    validateNewPassword(password, inputPassword(req.body, 'confirmPassword'));
    await q('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), reset.user_id]);
    await q('UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE id = ?', [reset.id]);
    await q('DELETE FROM remember_tokens WHERE user_id = ?', [reset.user_id]);
    res.json({ message: 'Votre mot de passe a été modifié. Vous pouvez vous connecter.' });
  }),
);

authRouter.post(
  '/auth/password',
  asyncHandler(async (req, res) => {
    const user = await requireUser(req, res);
    if (!(await verifyPassword(inputPassword(req.body, 'currentPassword'), user.password_hash))) {
      invalid('currentPassword', 'Le mot de passe actuel est incorrect.');
    }
    const newPassword = inputPassword(req.body, 'newPassword');
    validateNewPassword(newPassword, inputPassword(req.body, 'confirmPassword'), 'newPassword');

    await q('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(newPassword), user.id]);
    await q('DELETE FROM remember_tokens WHERE user_id = ?', [user.id]);
    await regenerateSession(req, res, {
      userId: Number(user.id),
      csrf: crypto.randomBytes(32).toString('hex'),
    });
    res.json({ message: 'Mot de passe modifié.', csrf: csrfToken(req) });
  }),
);
