/*
 * Routes des publications : fil d'actualité paginé, consultation unitaire, création,
 * suppression, J'aime, partage unique, commentaires, masquage personnel, signalement, tendances.
 */
import { Router } from 'express';
import { isStaff, requireAuth, requireUser } from '../src/auth.js';
import { q } from '../src/db.js';
import { abort, asyncHandler, inputString, invalid, queryInt, queryParam } from '../src/http.js';
import { findVisiblePost, notify, POST_VISIBLE_SQL, presentPost, presentPosts, visibilityParams } from '../src/present.js';
import { assertCleanText } from '../src/settings.js';
import { deleteUpload, storeUploadedImage, uploadMiddleware } from '../src/uploads.js';

export const postsRouter = Router();

const HASHTAG_REGEX = /#[\p{L}\p{N}_]{1,50}/gu;

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeSqlLike(str) {
  return str.replace(/[\\%_]/g, '\\$&');
}

postsRouter.get(
  '/feed',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const limit = queryInt(req, 'limit', 20, 1, 50);
    const before = queryInt(req, 'before', 0, 0, Number.MAX_SAFE_INTEGER);
    let tag = queryParam(req, 'tag', 51);
    if (tag !== '' && !tag.startsWith('#')) {
      tag = `#${tag}`;
    }
    if (tag !== '' && !/^#[\p{L}\p{N}_]{1,50}$/u.test(tag)) {
      abort(422, 'Hashtag invalide.');
    }

    const baseWhere = [POST_VISIBLE_SQL];
    const baseParams = visibilityParams(me);

    if (tag !== '') {
      baseWhere.push('p.body LIKE ?');
      baseParams.push(`%${escapeSqlLike(tag)}%`);
    }

    if (tag === '') {
      const where = [...baseWhere];
      const params = [...baseParams];
      if (before > 0) {
        where.push('p.id < ?');
        params.push(before);
      }
      params.push(limit + 1);
      const [rows] = await q(
        `SELECT p.* FROM posts p JOIN users a ON a.id = p.user_id
         WHERE ${where.join(' AND ')}
         ORDER BY p.id DESC LIMIT ?`,
        params,
      );
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore && pageRows.length > 0 ? Number(pageRows[pageRows.length - 1].id) : null;
      res.json({ posts: await presentPosts(pageRows, me), hasMore, nextCursor });
      return;
    }

    // Hashtag exact par lot (évite que #Hackathon ne corresponde à #Hackathon2026)
    const exactPattern = new RegExp(`${escapeRegExp(tag)}(?![\\p{L}\\p{N}_])`, 'iu');
    const matched = [];
    let cursor = before;
    let exhausted = false;

    while (matched.length < limit + 1 && !exhausted) {
      const where = [...baseWhere];
      const params = [...baseParams];
      if (cursor > 0) {
        where.push('p.id < ?');
        params.push(cursor);
      }
      params.push(100);
      const [batch] = await q(
        `SELECT p.* FROM posts p JOIN users a ON a.id = p.user_id
         WHERE ${where.join(' AND ')}
         ORDER BY p.id DESC LIMIT ?`,
        params,
      );
      if (batch.length < 100) {
        exhausted = true;
      }
      if (batch.length === 0) break;

      for (const row of batch) {
        cursor = Number(row.id);
        if (exactPattern.test(row.body)) {
          matched.push(row);
          if (matched.length >= limit + 1) break;
        }
      }
    }

    const hasMore = matched.length > limit;
    const pageRows = hasMore ? matched.slice(0, limit) : matched;
    const nextCursor = hasMore && pageRows.length > 0 ? Number(pageRows[pageRows.length - 1].id) : null;
    res.json({ posts: await presentPosts(pageRows, me), hasMore, nextCursor });
  }),
);

postsRouter.get(
  '/posts/:id(\\d+)',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const post = await findVisiblePost(id, me);
    res.json({ post: await presentPost(post, me) });
  }),
);

postsRouter.post(
  '/posts',
  requireAuth,
  uploadMiddleware.single('image'),
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const text = inputString(req.body, 'text', 1000, 'Publication');
    await assertCleanText('text', text);

    const image = await storeUploadedImage(req, 'image', 'posts');
    try {
      if (text === '' && image === null) {
        invalid('text', 'Écrivez un message ou ajoutez une image.');
      }
      const alt = inputString(req.body, 'imageAlt', 255);
      const [result] = await q('INSERT INTO posts (user_id, body, image, image_alt) VALUES (?, ?, ?, ?)', [
        me.id,
        text,
        image,
        alt,
      ]);
      const [rows] = await q('SELECT * FROM posts WHERE id = ?', [Number(result.insertId)]);
      res.json({ post: await presentPost(rows[0], me) });
    } catch (err) {
      if (image) await deleteUpload(image);
      throw err;
    }
  }),
);

postsRouter.delete(
  '/posts/:id(\\d+)',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const [rows] = await q('SELECT * FROM posts WHERE id = ?', [id]);
    const post = rows[0];
    if (!post) {
      abort(404, 'Publication introuvable.');
    }
    if (Number(post.user_id) !== Number(me.id) && !isStaff(me)) {
      abort(403, 'Vous ne pouvez supprimer que vos propres publications.');
    }
    await q('DELETE FROM posts WHERE id = ?', [id]);
    await deleteUpload(post.image);
    res.json({ ok: true });
  }),
);

postsRouter.post(
  '/posts/:id(\\d+)/like',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const post = await findVisiblePost(id, me);
    const [delRes] = await q('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?', [id, me.id]);
    if (delRes.affectedRows > 0) {
      await q("DELETE FROM notifications WHERE type = 'like' AND post_id = ? AND actor_id = ? AND read_at IS NULL", [
        id,
        me.id,
      ]);
    } else {
      await q('INSERT IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)', [id, me.id]);
      await notify(Number(post.user_id), 'like', Number(me.id), id, req);
    }
    res.json({ post: await presentPost(post, me) });
  }),
);

postsRouter.post(
  '/posts/:id(\\d+)/share',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    await findVisiblePost(id, me);
    const [insRes] = await q('INSERT IGNORE INTO post_shares (post_id, user_id) VALUES (?, ?)', [id, me.id]);
    if (insRes.affectedRows > 0) {
      await q('UPDATE posts SET shares_count = shares_count + 1 WHERE id = ?', [id]);
    }
    res.json({ post: await presentPost(await findVisiblePost(id, me), me) });
  }),
);

postsRouter.post(
  '/posts/:id(\\d+)/comments',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const post = await findVisiblePost(id, me);
    const text = inputString(req.body, 'text', 300, 'Commentaire');
    if (text === '') {
      invalid('text', 'Le commentaire est vide.');
    }
    await assertCleanText('text', text);
    await q('INSERT INTO comments (post_id, user_id, body) VALUES (?, ?, ?)', [id, me.id, text]);
    await notify(Number(post.user_id), 'comment', Number(me.id), id, req);
    res.json({ post: await presentPost(post, me) });
  }),
);

postsRouter.post(
  '/posts/:id(\\d+)/hide',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    await findVisiblePost(id, me);
    await q('INSERT IGNORE INTO post_hides (user_id, post_id) VALUES (?, ?)', [me.id, id]);
    res.json({ ok: true });
  }),
);

postsRouter.post(
  '/posts/:id(\\d+)/report',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const post = await findVisiblePost(id, me);
    if (Number(post.user_id) === Number(me.id)) {
      abort(400, 'Vous ne pouvez pas signaler votre propre publication.');
    }
    const reason = inputString(req.body, 'reason', 255, 'Motif') || 'Signalement depuis le fil d’actualité';
    const [existing] = await q(
      "SELECT 1 FROM reports WHERE post_id = ? AND reporter_id = ? AND status = 'open'",
      [id, me.id],
    );
    if (existing.length > 0) {
      res.json({ message: 'Vous avez déjà signalé cette publication. La modération va l’examiner.' });
      return;
    }
    await q('INSERT INTO reports (reporter_id, post_id, reason) VALUES (?, ?, ?)', [me.id, id, reason]);
    res.json({ message: 'Publication signalée. Merci de votre vigilance !' });
  }),
);

/** Hashtags les plus utilisés dans les publications visibles des 30 derniers jours. */
postsRouter.get(
  '/trends',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const [rows] = await q(
      `SELECT p.body FROM posts p JOIN users a ON a.id = p.user_id
       WHERE p.created_at > UTC_TIMESTAMP() - INTERVAL 30 DAY AND ${POST_VISIBLE_SQL}`,
      visibilityParams(me),
    );
    const counts = new Map();
    const labels = new Map();
    for (const row of rows) {
      const matches = String(row.body || '').match(HASHTAG_REGEX) || [];
      const seenInPost = new Set();
      for (const tag of matches) {
        const key = tag.toLowerCase();
        if (!labels.has(key)) labels.set(key, tag);
        if (!seenInPost.has(key)) {
          seenInPost.add(key);
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
    }
    const trends = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([key, count]) => ({ tag: labels.get(key), posts: count }));
    res.json({ trends });
  }),
);

/** Chiffres publics de la communauté (page d'accueil et fil). */
postsRouter.get(
  '/stats',
  asyncHandler(async (_req, res) => {
    const [[studentsRow]] = await q("SELECT COUNT(*) AS c FROM users WHERE status = 'validated'");
    const [[postsRow]] = await q(
      "SELECT COUNT(*) AS c FROM posts p JOIN users a ON a.id = p.user_id WHERE p.status = 'visible' AND a.status = 'validated'",
    );
    const [[univRow]] = await q(
      "SELECT COUNT(DISTINCT university) AS c FROM users WHERE status = 'validated' AND university <> ''",
    );
    res.json({
      students: Number(studentsRow.c),
      posts: Number(postsRow.c),
      universities: Number(univRow.c),
    });
  }),
);
