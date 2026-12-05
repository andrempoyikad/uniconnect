/*
 * Routes d'administration (admin.html).
 * Administrateurs : tout. Modérateurs : vue d'ensemble, publications et signalements.
 */
import { Router } from 'express';
import { findUser, requireRole } from '../src/auth.js';
import { appUrl } from '../src/config.js';
import { q } from '../src/db.js';
import {
  abort,
  asyncHandler,
  inputBool,
  inputString,
  invalid,
  iso,
  isValidEmail,
  queryInt,
  queryParam,
} from '../src/http.js';
import { sendMail } from '../src/mail.js';
import { presentUser, usersByIds } from '../src/present.js';
import { saveSettings, setting, settings, SETTINGS_DEFAULTS } from '../src/settings.js';
import { deleteUpload } from '../src/uploads.js';

export const adminRouter = Router();

const MONTH_LABELS = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sep', 'Oct', 'Nov', 'Déc'];

function escapeSqlLike(str) {
  return str.replace(/[\\%_]/g, '\\$&');
}

function adminUserRow(u, viewer) {
  return {
    ...presentUser(u, viewer),
    createdAt: iso(u.created_at),
    lastLoginAt: iso(u.last_login_at),
  };
}

function formatUtcDatetime(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** Évolution sur 12 mois : comptes cumulés et publications créées par mois. */
async function growthSeries() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1, 0, 0, 0));
  const keys = [];
  const labels = [];

  for (let i = 0; i < 12; i++) {
    const m = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
    const ym = `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, '0')}`;
    keys.push(ym);
    labels.push(MONTH_LABELS[m.getUTCMonth()]);
  }

  const since = formatUtcDatetime(start);
  const perMonth = async (table) => {
    const [rows] = await q(
      `SELECT DATE_FORMAT(created_at, '%Y-%m') AS m, COUNT(*) AS c FROM ${table} WHERE created_at >= ? GROUP BY m`,
      [since],
    );
    return new Map(rows.map((r) => [r.m, Number(r.c)]));
  };

  const newUsersMap = await perMonth('users');
  const newPostsMap = await perMonth('posts');
  const [[beforeRow]] = await q('SELECT COUNT(*) AS c FROM users WHERE created_at < ?', [since]);
  let total = Number(beforeRow.c);

  const users = [];
  const posts = [];
  const newUsers = [];
  for (const key of keys) {
    const countNew = newUsersMap.get(key) || 0;
    total += countNew;
    users.push(total);
    posts.push(newPostsMap.get(key) || 0);
    newUsers.push(countNew);
  }
  return { labels, users, posts, newUsers };
}

async function adminPostRows(viewer, { where = '1 = 1', params = [], limit = 25, offset = 0 } = {}) {
  const [rows] = await q(
    `SELECT p.*,
            (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS likes_count,
            (SELECT COUNT(*) FROM comments c JOIN users cu ON cu.id = c.user_id WHERE c.post_id = p.id AND cu.status = 'validated') AS comments_count
     FROM posts p
     WHERE ${where}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  const authors = await usersByIds(rows.map((r) => r.user_id));
  return rows.map((p) => {
    const author = authors.get(Number(p.user_id));
    return {
      id: Number(p.id),
      author: author ? presentUser(author, viewer) : null,
      text: p.body,
      image: p.image,
      createdAt: iso(p.created_at),
      likes: Number(p.likes_count),
      comments: Number(p.comments_count),
      status: p.status,
    };
  });
}

adminRouter.get(
  '/admin/overview',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin', 'moderator');
    const scalar = async (sql, params = []) => {
      const [[row]] = await q(sql, params);
      return Number(Object.values(row)[0] || 0);
    };

    const total = await scalar('SELECT COUNT(*) FROM users');
    const validated = await scalar("SELECT COUNT(*) FROM users WHERE status = 'validated'");
    const pending = await scalar("SELECT COUNT(*) FROM users WHERE status = 'pending'");
    const openReports = await scalar("SELECT COUNT(*) FROM reports WHERE status = 'open'");
    const activeUsers = await scalar(
      "SELECT COUNT(*) FROM users WHERE status = 'validated' AND last_login_at > UTC_TIMESTAMP() - INTERVAL 30 DAY",
    );
    const reportsTotal = await scalar('SELECT COUNT(*) FROM reports');
    const reportsClosed = await scalar("SELECT COUNT(*) FROM reports WHERE status <> 'open'");

    const growth = await growthSeries();
    const newThisMonth = growth.newUsers[growth.newUsers.length - 1];
    const newLastMonth = growth.newUsers[growth.newUsers.length - 2];
    const [recent] = await q('SELECT * FROM users ORDER BY created_at DESC, id DESC LIMIT 5');

    res.json({
      stats: {
        totalUsers: total,
        validated,
        pending,
        openReports,
        validatedRate: total ? Math.round((validated / total) * 1000) / 10 : 0,
        activityRate: validated ? Math.round((activeUsers / validated) * 100) : 0,
        newThisMonth,
        usersTrend: newLastMonth ? Math.round(((newThisMonth - newLastMonth) / newLastMonth) * 1000) / 10 : null,
        postsThisMonth: growth.posts[growth.posts.length - 1],
        resolvedRate: reportsTotal ? Math.round((reportsClosed / reportsTotal) * 100) : 100,
      },
      growth,
      recentUsers: recent.map((u) => adminUserRow(u, me)),
      recentPosts: await adminPostRows(me, { limit: 5, offset: 0 }),
      canManageUsers: me.role === 'admin',
    });
  }),
);

/* ------------------------------------------------------------------ */
/* Utilisateurs (administrateurs uniquement)                           */
/* ------------------------------------------------------------------ */

adminRouter.get(
  '/admin/users',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin');
    const qText = queryParam(req, 'q', 100);
    const status = queryParam(req, 'status', 20);
    const page = queryInt(req, 'page', 1, 1, 10000);
    const limit = queryInt(req, 'limit', 25, 1, 100);
    const offset = (page - 1) * limit;

    const where = ['1 = 1'];
    const params = [];
    if (['pending', 'validated', 'rejected'].includes(status)) {
      where.push('status = ?');
      params.push(status);
    }
    if (qText !== '') {
      const like = `%${escapeSqlLike(qText)}%`;
      where.push("(CONCAT_WS(' ', first_name, last_name, email, university, username) LIKE ?)");
      params.push(like);
    }

    const whereSql = where.join(' AND ');
    const [[countRow]] = await q(`SELECT COUNT(*) AS c FROM users WHERE ${whereSql}`, params);
    const [[pendingRow]] = await q("SELECT COUNT(*) AS c FROM users WHERE status = 'pending'");
    const total = Number(countRow.c);

    const [rows] = await q(
      `SELECT * FROM users WHERE ${whereSql} ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    res.json({
      users: rows.map((u) => adminUserRow(u, me)),
      total,
      pendingTotal: Number(pendingRow.c),
      page,
      limit,
      hasMore: offset + rows.length < total,
    });
  }),
);

adminRouter.post(
  '/admin/users/:id(\\d+)/:action(validate|reject)',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin');
    const id = Number(req.params.id);
    const { action } = req.params;
    const user = await findUser(id);
    if (!user) abort(404, 'Utilisateur introuvable.');
    if (user.role === 'admin') {
      abort(400, "Le statut d'un administrateur ne peut pas être modifié ici.");
    }

    if (action === 'validate') {
      await q("UPDATE users SET status = 'validated', validated_at = COALESCE(validated_at, UTC_TIMESTAMP()) WHERE id = ?", [
        id,
      ]);
      if (user.status !== 'validated') {
        const site = String(await setting('siteName'));
        await sendMail(
          user.email,
          `${site} — votre compte est validé`,
          `Bonjour ${user.first_name},\n\nVotre compte ${site} vient d'être validé. Vous pouvez vous connecter :\n${appUrl(req)}/login.html`,
        );
      }
    } else {
      await q("UPDATE users SET status = 'rejected' WHERE id = ?", [id]);
      await q('DELETE FROM remember_tokens WHERE user_id = ?', [id]);
      // Purge également toute session active appartenant à ce compte rejeté
      const [sessRows] = await q('SELECT sid, data FROM sessions');
      for (const s of sessRows) {
        try {
          const parsed = JSON.parse(s.data);
          if (Number(parsed.userId) === id) {
            await q('DELETE FROM sessions WHERE sid = ?', [s.sid]);
          }
        } catch {
          // ignore malformed session
        }
      }
    }

    res.json({ user: adminUserRow(await findUser(id), me) });
  }),
);

adminRouter.post(
  '/admin/users/:id(\\d+)/verify',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin');
    const id = Number(req.params.id);
    const user = await findUser(id);
    if (!user) abort(404, 'Utilisateur introuvable.');
    const nextVerified = Number(user.verified) ? 0 : 1;
    await q('UPDATE users SET verified = ? WHERE id = ?', [nextVerified, id]);
    res.json({ user: adminUserRow(await findUser(id), me) });
  }),
);

adminRouter.post(
  '/admin/users/:id(\\d+)/role',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin');
    const id = Number(req.params.id);
    if (id === Number(me.id)) {
      abort(400, 'Vous ne pouvez pas modifier votre propre rôle.');
    }
    const user = await findUser(id);
    if (!user) abort(404, 'Utilisateur introuvable.');
    if (user.role === 'admin') {
      abort(400, "Le rôle d'un administrateur ne peut pas être modifié ici.");
    }
    const requested = inputString(req.body, 'role', 20);
    const nextRole = requested === 'moderator' || (requested === '' && user.role === 'student') ? 'moderator' : 'student';
    await q('UPDATE users SET role = ? WHERE id = ?', [nextRole, id]);
    res.json({ user: adminUserRow(await findUser(id), me) });
  }),
);

/* ------------------------------------------------------------------ */
/* Publications                                                        */
/* ------------------------------------------------------------------ */

adminRouter.get(
  '/admin/posts',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin', 'moderator');
    const status = queryParam(req, 'status', 20);
    const qText = queryParam(req, 'q', 100);
    const page = queryInt(req, 'page', 1, 1, 10000);
    const limit = queryInt(req, 'limit', 25, 1, 100);
    const offset = (page - 1) * limit;

    const where = ['1 = 1'];
    const params = [];
    if (['visible', 'hidden'].includes(status)) {
      where.push('p.status = ?');
      params.push(status);
    }
    if (qText !== '') {
      where.push('p.body LIKE ?');
      params.push(`%${escapeSqlLike(qText)}%`);
    }

    const whereSql = where.join(' AND ');
    const [[countRow]] = await q(`SELECT COUNT(*) AS c FROM posts p WHERE ${whereSql}`, params);
    const [[hiddenRow]] = await q("SELECT COUNT(*) AS c FROM posts WHERE status = 'hidden'");
    const total = Number(countRow.c);

    const posts = await adminPostRows(me, { where: whereSql, params, limit, offset });
    res.json({
      posts,
      total,
      hiddenTotal: Number(hiddenRow.c),
      page,
      limit,
      hasMore: offset + posts.length < total,
    });
  }),
);

adminRouter.post(
  '/admin/posts/:id(\\d+)/:action(hide|show)',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin', 'moderator');
    const id = Number(req.params.id);
    const nextStatus = req.params.action === 'hide' ? 'hidden' : 'visible';
    const [upd] = await q('UPDATE posts SET status = ? WHERE id = ?', [nextStatus, id]);
    if (upd.affectedRows === 0) {
      const [exists] = await q('SELECT 1 FROM posts WHERE id = ?', [id]);
      if (exists.length === 0) abort(404, 'Publication introuvable.');
    }
    res.json({ ok: true });
  }),
);

adminRouter.delete(
  '/admin/posts/:id(\\d+)',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin', 'moderator');
    const id = Number(req.params.id);
    const [rows] = await q('SELECT * FROM posts WHERE id = ?', [id]);
    const post = rows[0];
    if (!post) abort(404, 'Publication introuvable.');
    await q('DELETE FROM posts WHERE id = ?', [id]);
    await deleteUpload(post.image);
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Signalements                                                        */
/* ------------------------------------------------------------------ */

adminRouter.get(
  '/admin/reports',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin', 'moderator');
    const status = queryParam(req, 'status', 20);
    const page = queryInt(req, 'page', 1, 1, 10000);
    const limit = queryInt(req, 'limit', 25, 1, 100);
    const offset = (page - 1) * limit;

    const where = ['1 = 1'];
    const params = [];
    if (['open', 'resolved', 'dismissed'].includes(status)) {
      where.push('r.status = ?');
      params.push(status);
    }

    const whereSql = where.join(' AND ');
    const [[countRow]] = await q(`SELECT COUNT(*) AS c FROM reports r WHERE ${whereSql}`, params);
    const [[openRow]] = await q("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'");
    const total = Number(countRow.c);

    const [rows] = await q(
      `SELECT r.*, p.body AS post_body, p.user_id AS post_author_id, p.status AS post_status
       FROM reports r
       LEFT JOIN posts p ON p.id = r.post_id
       WHERE ${whereSql}
       ORDER BY (r.status = 'open') DESC, r.created_at DESC, r.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    const userIds = rows.flatMap((r) => [r.reporter_id, r.reported_user_id, r.post_author_id]);
    const users = await usersByIds(userIds);
    const presentOpt = (uid) => {
      if (uid === null || uid === undefined) return null;
      const u = users.get(Number(uid));
      return u ? presentUser(u, me) : null;
    };

    res.json({
      reports: rows.map((r) => ({
        id: Number(r.id),
        reporter: presentOpt(r.reporter_id),
        postId: r.post_id !== null ? Number(r.post_id) : null,
        postText: r.post_body,
        postStatus: r.post_status || null,
        postAuthor: presentOpt(r.post_author_id),
        reportedUser: presentOpt(r.reported_user_id),
        reason: r.reason,
        status: r.status,
        createdAt: iso(r.created_at),
      })),
      total,
      openTotal: Number(openRow.c),
      page,
      limit,
      hasMore: offset + rows.length < total,
    });
  }),
);

adminRouter.post(
  '/admin/reports/:id(\\d+)/:action(resolve|dismiss|reopen)',
  asyncHandler(async (req, res) => {
    const me = await requireRole(req, res, 'admin', 'moderator');
    const id = Number(req.params.id);
    const status = { resolve: 'resolved', dismiss: 'dismissed', reopen: 'open' }[req.params.action];
    const [upd] = await q(
      "UPDATE reports SET status = ?, handled_by = ?, handled_at = IF(? = 'open', NULL, UTC_TIMESTAMP()) WHERE id = ?",
      [status, status === 'open' ? null : me.id, status, id],
    );
    if (upd.affectedRows === 0) {
      const [exists] = await q('SELECT 1 FROM reports WHERE id = ?', [id]);
      if (exists.length === 0) abort(404, 'Signalement introuvable.');
    }
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Messages reçus via le formulaire de contact                         */
/* ------------------------------------------------------------------ */

adminRouter.get(
  '/admin/contact',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin');
    const page = queryInt(req, 'page', 1, 1, 10000);
    const limit = queryInt(req, 'limit', 25, 1, 100);
    const offset = (page - 1) * limit;

    const [[countRow]] = await q('SELECT COUNT(*) AS c FROM contact_messages');
    const total = Number(countRow.c);
    const [rows] = await q(
      'SELECT id, name, email, subject, message, created_at FROM contact_messages ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
      [limit, offset],
    );

    res.json({
      messages: rows.map((m) => ({
        id: Number(m.id),
        name: m.name,
        email: m.email,
        subject: m.subject,
        message: m.message,
        createdAt: iso(m.created_at),
      })),
      total,
      page,
      limit,
      hasMore: offset + rows.length < total,
    });
  }),
);

adminRouter.delete(
  '/admin/contact/:id(\\d+)',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin');
    await q('DELETE FROM contact_messages WHERE id = ?', [Number(req.params.id)]);
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Paramètres de la plateforme                                         */
/* ------------------------------------------------------------------ */

adminRouter.get(
  '/admin/settings',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin');
    res.json({ settings: await settings(), defaults: SETTINGS_DEFAULTS });
  }),
);

adminRouter.put(
  '/admin/settings',
  asyncHandler(async (req, res) => {
    await requireRole(req, res, 'admin');
    const siteName = inputString(req.body, 'siteName', 60, 'Nom de la plateforme');
    const contactEmail = inputString(req.body, 'contactEmail', 190, 'E-mail de contact');
    if (siteName === '') invalid('siteName', 'Le nom de la plateforme est obligatoire.');
    if (contactEmail !== '' && !isValidEmail(contactEmail)) {
      invalid('contactEmail', 'Adresse e-mail invalide.');
    }

    const size = Number(req.body?.maxImageSize ?? 5);
    await saveSettings({
      siteName,
      contactEmail,
      contactPhone: inputString(req.body, 'contactPhone', 40, 'Téléphone'),
      contactAddress: inputString(req.body, 'contactAddress', 300, 'Adresse'),
      openingHours: inputString(req.body, 'openingHours', 300, 'Horaires'),
      openRegistration: inputBool(req.body, 'openRegistration'),
      approvalRequired: inputBool(req.body, 'approvalRequired'),
      autoModeration: inputBool(req.body, 'autoModeration'),
      bannedWords: inputString(req.body, 'bannedWords', 5000, 'Mots interdits'),
      maxImageSize: [2, 5, 10].includes(size) ? size : 5,
      defaultRole: inputString(req.body, 'defaultRole') === 'moderator' ? 'moderator' : 'student',
    });
    res.json({ settings: await settings() });
  }),
);
