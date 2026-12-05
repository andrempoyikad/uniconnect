/*
 * Routes des étudiants : annuaire paginé & filtré, suggestions, profils,
 * abonnements, signalement de profil, édition du profil, préférences.
 */
import { Router } from 'express';
import { findUser, isStaff, requireAuth, requireUser } from '../src/auth.js';
import { config } from '../src/config.js';
import { q } from '../src/db.js';
import { abort, asyncHandler, inputBool, inputString, invalid, queryInt, queryParam } from '../src/http.js';
import {
  followingIds,
  notify,
  POST_VISIBLE_SQL,
  presentPosts,
  presentUser,
  STUDY_YEARS,
  visibilityParams,
} from '../src/present.js';
import { assertCleanText } from '../src/settings.js';
import { deleteUpload, storeUploadedImage, uploadMiddleware } from '../src/uploads.js';

export const usersRouter = Router();

const FOLLOWERS_COUNT_SQL = '(SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) AS followers_count';

function escapeSqlLike(str) {
  return str.replace(/[\\%_]/g, '\\$&');
}

/** Annuaire « Découvrir » : filtrage et pagination côté serveur. */
usersRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const qText = queryParam(req, 'q', 100);
    const university = queryParam(req, 'university', 120);
    const faculty = queryParam(req, 'faculty', 120);
    const year = queryParam(req, 'year', 20);
    const followingOnly = ['1', 'true', 'yes'].includes(queryParam(req, 'following', 10).toLowerCase());
    const page = queryInt(req, 'page', 1, 1, 10000);
    const limit = queryInt(req, 'limit', 24, 1, 100);
    const offset = (page - 1) * limit;

    const where = ["u.status = 'validated'", 'u.id <> ?'];
    const params = [me.id];

    if (qText !== '') {
      const like = `%${escapeSqlLike(qText)}%`;
      where.push(
        "(CONCAT_WS(' ', u.first_name, u.last_name, u.username, IF(u.show_university = 1, u.university, ''), u.faculty, u.study_year) LIKE ?)",
      );
      params.push(like);
    }
    if (university !== '') {
      where.push('u.show_university = 1 AND u.university = ?');
      params.push(university);
    }
    if (faculty !== '') {
      where.push('u.faculty = ?');
      params.push(faculty);
    }
    if (year !== '') {
      where.push('u.study_year = ?');
      params.push(year);
    }
    if (followingOnly) {
      where.push('EXISTS (SELECT 1 FROM follows fx WHERE fx.follower_id = ? AND fx.followed_id = u.id)');
      params.push(me.id);
    }

    const whereSql = where.join(' AND ');
    const [[countRow]] = await q(`SELECT COUNT(*) AS c FROM users u WHERE ${whereSql}`, params);
    const total = Number(countRow.c);

    const [rows] = await q(
      `SELECT u.*, ${FOLLOWERS_COUNT_SQL} FROM users u
       WHERE ${whereSql}
       ORDER BY u.first_name, u.last_name, u.id
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    res.json({
      users: rows.map((u) => presentUser(u, me)),
      total,
      page,
      limit,
      hasMore: offset + rows.length < total,
    });
  }),
);

/** Suggestions : étudiants non suivis, ceux de la même université d'abord. */
usersRouter.get(
  '/users/suggestions',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const [rows] = await q(
      `SELECT u.*, ${FOLLOWERS_COUNT_SQL} FROM users u
       WHERE u.status = 'validated' AND u.id <> ?
         AND NOT EXISTS (SELECT 1 FROM follows x WHERE x.follower_id = ? AND x.followed_id = u.id)
       ORDER BY (u.university <> '' AND u.university = ?) DESC, followers_count DESC, u.created_at DESC
       LIMIT 4`,
      [me.id, me.id, me.university],
    );
    res.json({ users: rows.map((u) => presentUser(u, me)) });
  }),
);

async function findProfile(id, viewer) {
  const user = await findUser(id);
  if (!user || (user.status !== 'validated' && !isStaff(viewer) && Number(user.id) !== Number(viewer.id))) {
    abort(404, "Cet étudiant n'existe pas ou n'est plus inscrit.");
  }
  return user;
}

async function canSeePosts(user, viewer) {
  if (!Number(user.is_private) || Number(user.id) === Number(viewer.id)) {
    return true;
  }
  const following = await followingIds(Number(viewer.id));
  return following.includes(Number(user.id));
}

usersRouter.get(
  '/users/:id(\\d+)',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const user = await findProfile(id, me);
    const [[postCount]] = await q(
      `SELECT COUNT(*) AS c FROM posts p JOIN users a ON a.id = p.user_id WHERE p.user_id = ? AND ${POST_VISIBLE_SQL}`,
      [id, ...visibilityParams(me)],
    );
    const [[followersRow]] = await q('SELECT COUNT(*) AS c FROM follows WHERE followed_id = ?', [id]);
    const [[followingRow]] = await q('SELECT COUNT(*) AS c FROM follows WHERE follower_id = ?', [id]);
    const myFollowing = await followingIds(Number(me.id));
    const visible = await canSeePosts(user, me);

    res.json({
      user: presentUser(user, me),
      isOwn: id === Number(me.id),
      isFollowing: myFollowing.includes(id),
      postsLocked: !visible,
      stats: {
        posts: Number(postCount.c),
        followers: Number(followersRow.c),
        following: Number(followingRow.c),
      },
    });
  }),
);

usersRouter.get(
  '/users/:id(\\d+)/posts',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    const user = await findProfile(id, me);
    if (!(await canSeePosts(user, me))) {
      res.json({ posts: [], hasMore: false, nextCursor: null });
      return;
    }

    const limit = queryInt(req, 'limit', 20, 1, 50);
    const before = queryInt(req, 'before', 0, 0, Number.MAX_SAFE_INTEGER);
    const where = ['p.user_id = ?', POST_VISIBLE_SQL];
    const params = [id, ...visibilityParams(me)];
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
  }),
);

/** Suivre / ne plus suivre (bascule). */
usersRouter.post(
  '/users/:id(\\d+)/follow',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    if (id === Number(me.id)) {
      abort(400, 'Vous ne pouvez pas vous suivre vous-même.');
    }
    const target = await findUser(id);
    if (!target || target.status !== 'validated') {
      abort(404, "Cet étudiant n'existe pas.");
    }
    const [delRes] = await q('DELETE FROM follows WHERE follower_id = ? AND followed_id = ?', [me.id, id]);
    const removed = delRes.affectedRows > 0;
    if (!removed) {
      await q('INSERT IGNORE INTO follows (follower_id, followed_id) VALUES (?, ?)', [me.id, id]);
      await notify(id, 'follow', Number(me.id), null, req);
    }
    const [[followersRow]] = await q('SELECT COUNT(*) AS c FROM follows WHERE followed_id = ?', [id]);
    res.json({
      following: !removed,
      followers: Number(followersRow.c),
      followingIds: await followingIds(Number(me.id)),
    });
  }),
);

/** Signaler un profil utilisateur. */
usersRouter.post(
  '/users/:id(\\d+)/report',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const id = Number(req.params.id);
    if (id === Number(me.id)) {
      abort(400, 'Vous ne pouvez pas signaler votre propre profil.');
    }
    const target = await findUser(id);
    if (!target || target.status !== 'validated') {
      abort(404, "Cet étudiant n'existe pas.");
    }
    const reason = inputString(req.body, 'reason', 255, 'Motif') || 'Signalement de profil';
    const [existing] = await q(
      "SELECT 1 FROM reports WHERE reported_user_id = ? AND reporter_id = ? AND status = 'open'",
      [id, me.id],
    );
    if (existing.length > 0) {
      res.json({ message: 'Vous avez déjà signalé ce profil. La modération va l’examiner.' });
      return;
    }
    await q('INSERT INTO reports (reporter_id, reported_user_id, reason) VALUES (?, ?, ?)', [me.id, id, reason]);
    res.json({ message: 'Profil signalé. Merci de votre vigilance !' });
  }),
);

/** Mise à jour du profil (multipart : champs texte + avatar / couverture facultatifs). */
usersRouter.post(
  '/me/profile',
  requireAuth,
  uploadMiddleware.fields([
    { name: 'avatar', maxCount: 1 },
    { name: 'cover', maxCount: 1 },
  ]),
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    const firstName = inputString(req.body, 'firstName', 60, 'Prénom');
    const lastName = inputString(req.body, 'lastName', 60, 'Nom');
    const username = inputString(req.body, 'username', 30, "Nom d'utilisateur").toLowerCase();
    const university = inputString(req.body, 'university', 120, 'Université');
    const faculty = inputString(req.body, 'faculty', 120, 'Filière');
    const year = inputString(req.body, 'year', 20, "Année d'étude");
    const bio = inputString(req.body, 'bio', 300, 'Biographie');

    if (firstName === '') invalid('firstName', 'Le prénom est obligatoire.');
    if (lastName === '') invalid('lastName', 'Le nom est obligatoire.');
    if (!/^[a-z0-9._]{3,30}$/.test(username)) {
      invalid('username', 'Lettres minuscules, chiffres, points et tirets bas uniquement (3 à 30 caractères).');
    }
    const [taken] = await q('SELECT 1 FROM users WHERE username = ? AND id <> ?', [username, me.id]);
    if (taken.length > 0) {
      invalid('username', "Ce nom d'utilisateur est déjà pris.");
    }
    if (year !== '' && !STUDY_YEARS.includes(year)) {
      invalid('year', "Année d'étude invalide.");
    }

    const rawSkills = inputString(req.body, 'skills', 600, 'Compétences');
    const skills = [
      ...new Set(
        rawSkills
          .split(',')
          .map((s) => Array.from(s.trim()).slice(0, 30).join(''))
          .filter(Boolean),
      ),
    ];
    if (skills.length > 15) {
      invalid('skills', '15 compétences au maximum.');
    }

    await assertCleanText('bio', `${bio} ${skills.join(' ')}`);

    let avatar = null;
    let cover = null;
    try {
      avatar = await storeUploadedImage(req, 'avatar', 'avatars');
      cover = await storeUploadedImage(req, 'cover', 'covers');

      await q(
        `UPDATE users
         SET first_name = ?, last_name = ?, username = ?, university = ?, faculty = ?, study_year = ?, bio = ?, skills = ?,
             avatar = COALESCE(?, avatar), cover = COALESCE(?, cover)
         WHERE id = ?`,
        [firstName, lastName, username, university, faculty, year, bio, JSON.stringify(skills), avatar, cover, me.id],
      );
    } catch (err) {
      if (avatar) await deleteUpload(avatar);
      if (cover) await deleteUpload(cover);
      throw err;
    }

    if (avatar && me.avatar) await deleteUpload(me.avatar);
    if (cover && me.cover) await deleteUpload(me.cover);

    const updated = await findUser(Number(me.id));
    res.json({ user: presentUser(updated, updated) });
  }),
);

usersRouter.put(
  '/me/settings',
  asyncHandler(async (req, res) => {
    const me = await requireUser(req, res);
    await q('UPDATE users SET email_notifications = ?, is_private = ?, show_university = ? WHERE id = ?', [
      inputBool(req.body, 'emailNotifications') ? 1 : 0,
      inputBool(req.body, 'privateAccount') ? 1 : 0,
      inputBool(req.body, 'showUniversity') ? 1 : 0,
      me.id,
    ]);
    const updated = await findUser(Number(me.id));
    res.json({ user: presentUser(updated, updated) });
  }),
);

/** Listes d'options pour les formulaires et les filtres (référentiel + valeurs existantes). */
usersRouter.get(
  '/meta/options',
  asyncHandler(async (req, res) => {
    await requireUser(req, res);
    const mergeCol = async (base, column, extraWhere = '') => {
      const [rows] = await q(
        `SELECT DISTINCT ${column} AS v FROM users WHERE status = 'validated' AND ${column} <> '' ${extraWhere}`,
      );
      const set = new Set([...(base || []), ...rows.map((r) => r.v)]);
      return [...set].sort((a, b) => a.localeCompare(b, 'fr'));
    };

    const onlyVisible = queryParam(req, 'scope', 20) === 'directory';
    const universities = await mergeCol(
      onlyVisible ? [] : config('reference.universities', []),
      'university',
      onlyVisible ? 'AND show_university = 1' : '',
    );
    const faculties = await mergeCol(onlyVisible ? [] : config('reference.faculties', []), 'faculty');
    const years = onlyVisible
      ? (await q("SELECT DISTINCT study_year AS v FROM users WHERE status = 'validated' AND study_year <> ''"))[0]
          .map((r) => r.v)
          .sort((a, b) => STUDY_YEARS.indexOf(a) - STUDY_YEARS.indexOf(b))
      : STUDY_YEARS;

    res.json({ universities, faculties, years });
  }),
);
