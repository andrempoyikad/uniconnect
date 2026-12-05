/*
 * Routes sociales : notifications, messagerie privée, formulaire de contact.
 */
import { Router } from 'express';
import { findUser, requireUser } from '../src/auth.js';
import { q } from '../src/db.js';
import { abort, asyncHandler, clientIp, inputString, invalid, iso, isValidEmail } from '../src/http.js';
import { sendMail } from '../src/mail.js';
import { NOTIFICATION_TEXTS, notify, presentUser, usersByIds } from '../src/present.js';
import { assertCleanText, setting } from '../src/settings.js';

export const socialRouter = Router();

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

socialRouter.get(
  '/notifications',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const [rows] = await q(
      `SELECT n.*,
              (p.id IS NOT NULL AND p.status = 'visible' AND a.status = 'validated') AS post_available
       FROM notifications n
       LEFT JOIN posts p ON p.id = n.post_id
       LEFT JOIN users a ON a.id = p.user_id
       WHERE n.user_id = ?
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT 30`,
      [me.id],
    );

    const actors = await usersByIds(rows.map((r) => r.actor_id));
    const items = rows.map((n) => {
      const actor = n.actor_id ? actors.get(Number(n.actor_id)) : null;
      return {
        id: Number(n.id),
        type: n.type,
        actor: actor ? presentUser(actor, me) : null,
        text: NOTIFICATION_TEXTS[n.type] || '',
        postId: n.post_id !== null ? Number(n.post_id) : null,
        postAvailable: n.post_id !== null ? Boolean(n.post_available) : null,
        createdAt: iso(n.created_at),
        read: n.read_at !== null,
      };
    });

    const [[unreadRow]] = await q(
      'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL',
      [me.id],
    );
    res.json({ notifications: items, unread: Number(unreadRow.c) });
  }),
);

socialRouter.post(
  '/notifications/:id(\\d+)/read',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    await q('UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ? AND read_at IS NULL', [
      Number(req.params.id),
      me.id,
    ]);
    res.json({ ok: true });
  }),
);

socialRouter.post(
  '/notifications/read-all',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    await q('UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND read_at IS NULL', [me.id]);
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Messagerie                                                          */
/* ------------------------------------------------------------------ */

function presentMessage(m, meId) {
  return {
    id: Number(m.id),
    from: Number(m.sender_id) === Number(meId) ? 'me' : 'them',
    text: m.body,
    createdAt: iso(m.created_at),
  };
}

async function findCorrespondent(id, me) {
  if (id === Number(me.id)) {
    abort(400, 'Vous ne pouvez pas vous écrire à vous-même.');
  }
  const user = await findUser(id);
  if (!user || user.status !== 'validated') {
    abort(404, "Cet étudiant n'existe pas.");
  }
  return user;
}

socialRouter.get(
  '/messages',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const meId = Number(me.id);
    const [last] = await q(
      `SELECT m.* FROM messages m
       JOIN (
         SELECT IF(sender_id = ?, recipient_id, sender_id) AS other_id, MAX(id) AS last_id
         FROM messages WHERE sender_id = ? OR recipient_id = ? GROUP BY other_id
       ) t ON t.last_id = m.id
       ORDER BY m.id DESC LIMIT 50`,
      [meId, meId, meId],
    );

    const [unreadRows] = await q(
      'SELECT sender_id, COUNT(*) AS c FROM messages WHERE recipient_id = ? AND read_at IS NULL GROUP BY sender_id',
      [meId],
    );
    const unread = new Map(unreadRows.map((r) => [Number(r.sender_id), Number(r.c)]));
    const otherIds = last.map((m) => (Number(m.sender_id) === meId ? Number(m.recipient_id) : Number(m.sender_id)));
    const users = await usersByIds(otherIds);

    const conversations = [];
    let totalUnread = 0;
    for (let i = 0; i < last.length; i++) {
      const m = last[i];
      const otherId = otherIds[i];
      const other = users.get(otherId);
      if (other && other.status === 'validated') {
        const count = unread.get(otherId) || 0;
        totalUnread += count;
        conversations.push({
          user: presentUser(other, me),
          last: presentMessage(m, meId),
          unread: count,
        });
      }
    }
    res.json({ conversations, unread: totalUnread });
  }),
);

socialRouter.get(
  '/messages/:id(\\d+)',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const other = await findCorrespondent(id, me);
    const meId = Number(me.id);

    const [rows] = await q(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
         ORDER BY id DESC LIMIT 200
       ) t ORDER BY id`,
      [meId, id, id, meId],
    );

    let markedRead = false;
    const [unreadCheck] = await q(
      'SELECT 1 FROM messages WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL LIMIT 1',
      [id, meId],
    );
    if (unreadCheck.length > 0) {
      await q('UPDATE messages SET read_at = UTC_TIMESTAMP() WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL', [
        id,
        meId,
      ]);
      markedRead = true;
    }

    const [notifCheck] = await q(
      "SELECT 1 FROM notifications WHERE user_id = ? AND actor_id = ? AND type = 'message' AND read_at IS NULL LIMIT 1",
      [meId, id],
    );
    if (notifCheck.length > 0) {
      await q(
        "UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND actor_id = ? AND type = 'message' AND read_at IS NULL",
        [meId, id],
      );
      markedRead = true;
    }

    res.json({
      user: presentUser(other, me),
      messages: rows.map((m) => presentMessage(m, meId)),
      markedRead,
    });
  }),
);

socialRouter.post(
  '/messages/:id(\\d+)',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    await findCorrespondent(id, me);

    const text = inputString(req.body, 'text', 1000, 'Message');
    if (text === '') {
      invalid('text', 'Le message est vide.');
    }
    await assertCleanText('text', text);

    const [result] = await q('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)', [
      me.id,
      id,
      text,
    ]);
    const [rows] = await q('SELECT * FROM messages WHERE id = ?', [Number(result.insertId)]);

    const [pending] = await q(
      "SELECT 1 FROM notifications WHERE user_id = ? AND actor_id = ? AND type = 'message' AND read_at IS NULL",
      [id, me.id],
    );
    if (pending.length === 0) {
      await notify(id, 'message', Number(me.id), null, req);
    }

    res.json({ message: presentMessage(rows[0], Number(me.id)) });
  }),
);

/* ------------------------------------------------------------------ */
/* Formulaire de contact (page d'accueil, public)                      */
/* ------------------------------------------------------------------ */

const CONTACT_SUBJECTS = ['Question générale', 'Partenariat universitaire', 'Signaler un problème', 'Autre'];

socialRouter.post(
  '/contact',
  asyncHandler(async (req, res) => {
    const name = inputString(req.body, 'name', 100, 'Nom complet');
    const email = inputString(req.body, 'email', 190, 'Adresse e-mail').toLowerCase();
    let subject = inputString(req.body, 'subject', 100, 'Sujet');
    const message = inputString(req.body, 'message', 3000, 'Message');

    if (name === '') invalid('name', 'Le nom est obligatoire.');
    if (!isValidEmail(email)) invalid('email', 'Veuillez saisir une adresse e-mail valide.');
    if (!CONTACT_SUBJECTS.includes(subject)) subject = 'Autre';
    if (Array.from(message).length < 10) {
      invalid('message', 'Le message doit contenir au moins 10 caractères.');
    }

    const ip = clientIp(req);
    const [[recentRow]] = await q(
      'SELECT COUNT(*) AS c FROM contact_messages WHERE ip = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR',
      [ip],
    );
    if (Number(recentRow.c) >= 5) {
      abort(429, 'Vous avez envoyé plusieurs messages récemment. Réessayez plus tard.');
    }

    await q('INSERT INTO contact_messages (name, email, subject, message, ip) VALUES (?, ?, ?, ?, ?)', [
      name,
      email,
      subject,
      message,
      ip,
    ]);

    const to = String((await setting('contactEmail')) || '');
    if (to !== '') {
      const site = String(await setting('siteName'));
      await sendMail(to, `[${site}] ${subject}`, `Message de ${name} <${email}> :\n\n${message}`);
    }

    res.json({ message: 'Merci ! Votre message a bien été envoyé. Nous vous répondrons rapidement.' });
  }),
);
