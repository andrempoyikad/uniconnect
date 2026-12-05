/*
 * UniConnect — mise en forme des données renvoyées au front-end, règles de visibilité et notifications.
 */
import { isStaff, findUser } from './auth.js';
import { appUrl } from './config.js';
import { placeholders, q } from './db.js';
import { abort, iso } from './http.js';
import { mailEnabled, sendMail } from './mail.js';
import { setting } from './settings.js';

export const STUDY_YEARS = ['1re année', '2e année', '3e année', '4e année', '5e année', 'Master', 'Doctorat'];

export function fullName(u) {
  return `${u.first_name || ''} ${u.last_name || ''}`.trim();
}

/** Profil public d'un utilisateur ; l'e-mail et les préférences ne sont donnés qu'à l'intéressé. */
export function presentUser(u, viewer = null) {
  const own = viewer !== null && Number(viewer.id) === Number(u.id);
  const showUniversity = own || isStaff(viewer) || Number(u.show_university) === 1;
  let skills = [];
  if (u.skills) {
    try {
      const parsed = JSON.parse(String(u.skills));
      if (Array.isArray(parsed)) skills = parsed;
    } catch {
      skills = [];
    }
  }

  const data = {
    id: Number(u.id),
    firstName: u.first_name,
    lastName: u.last_name,
    fullName: fullName(u),
    username: u.username,
    avatar: u.avatar,
    cover: u.cover,
    university: showUniversity ? u.university : '',
    faculty: u.faculty,
    year: u.study_year,
    bio: u.bio,
    skills,
    verified: Boolean(u.verified),
    role: u.role,
    isPrivate: Boolean(u.is_private),
    joined: iso(u.created_at),
  };

  if (u.followers_count !== undefined) {
    data.followers = Number(u.followers_count);
  }
  if (own || isStaff(viewer)) {
    data.email = u.email;
    data.status = u.status;
  }
  if (own) {
    data.settings = {
      emailNotifications: Boolean(u.email_notifications),
      privateAccount: Boolean(u.is_private),
      showUniversity: Boolean(u.show_university),
    };
  }
  return data;
}

/** Charge plusieurs utilisateurs : Map<number, row>. */
export async function usersByIds(ids) {
  const unique = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) {
    return new Map();
  }
  const [rows] = await q(`SELECT * FROM users WHERE id IN (${placeholders(unique)})`, unique);
  const map = new Map();
  for (const row of rows) {
    map.set(Number(row.id), row);
  }
  return map;
}

export async function followingIds(userId) {
  const [rows] = await q('SELECT followed_id FROM follows WHERE follower_id = ?', [userId]);
  return rows.map((r) => Number(r.followed_id));
}

/**
 * Condition SQL de visibilité d'une publication `p` (auteur `a`) pour un lecteur :
 * publication non masquée par la modération, auteur validé, non masquée par le lecteur,
 * et compte public, ou lecteur = auteur, ou lecteur abonné.
 */
export const POST_VISIBLE_SQL = `p.status = 'visible' AND a.status = 'validated'
  AND NOT EXISTS (SELECT 1 FROM post_hides h WHERE h.post_id = p.id AND h.user_id = ?)
  AND (a.is_private = 0 OR a.id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followed_id = a.id))`;

export function visibilityParams(viewer) {
  const id = Number(viewer.id);
  return [id, id, id];
}

/** Publication visible par le lecteur, sinon erreur 404. */
export async function findVisiblePost(postId, viewer) {
  const [rows] = await q(
    `SELECT p.* FROM posts p JOIN users a ON a.id = p.user_id WHERE p.id = ? AND ${POST_VISIBLE_SQL}`,
    [postId, ...visibilityParams(viewer)],
  );
  if (!rows[0]) {
    abort(404, "Cette publication n'existe pas ou n'est plus disponible.");
  }
  return rows[0];
}

/** Publications complètes (auteur, J'aime, commentaires) pour l'affichage dans le fil. */
export async function presentPosts(rows, viewer) {
  if (!rows || rows.length === 0) {
    return [];
  }
  const ids = rows.map((p) => Number(p.id));
  const inClause = placeholders(ids);

  const [likeRows] = await q(
    `SELECT post_id, COUNT(*) AS c FROM post_likes WHERE post_id IN (${inClause}) GROUP BY post_id`,
    ids,
  );
  const likes = new Map(likeRows.map((r) => [Number(r.post_id), Number(r.c)]));

  const [likedRows] = await q(
    `SELECT post_id FROM post_likes WHERE user_id = ? AND post_id IN (${inClause})`,
    [Number(viewer.id), ...ids],
  );
  const liked = new Set(likedRows.map((r) => Number(r.post_id)));

  const [sharedRows] = await q(
    `SELECT post_id FROM post_shares WHERE user_id = ? AND post_id IN (${inClause})`,
    [Number(viewer.id), ...ids],
  );
  const shared = new Set(sharedRows.map((r) => Number(r.post_id)));

  const [commentRows] = await q(
    `SELECT c.* FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.post_id IN (${inClause}) AND u.status = 'validated'
     ORDER BY c.created_at, c.id`,
    ids,
  );

  const authorIds = [
    ...rows.map((p) => Number(p.user_id)),
    ...commentRows.map((c) => Number(c.user_id)),
  ];
  const users = await usersByIds(authorIds);

  const commentsByPost = new Map();
  for (const c of commentRows) {
    const pid = Number(c.post_id);
    if (!commentsByPost.has(pid)) commentsByPost.set(pid, []);
    const commentAuthor = users.get(Number(c.user_id));
    commentsByPost.get(pid).push({
      id: Number(c.id),
      author: commentAuthor ? presentUser(commentAuthor, viewer) : null,
      text: c.body,
      createdAt: iso(c.created_at),
    });
  }

  return rows.map((p) => {
    const id = Number(p.id);
    const author = users.get(Number(p.user_id));
    return {
      id,
      author: author ? presentUser(author, viewer) : null,
      isMine: Number(p.user_id) === Number(viewer.id),
      text: p.body,
      image: p.image,
      imageAlt: p.image_alt,
      createdAt: iso(p.created_at),
      likes: likes.get(id) ?? 0,
      liked: liked.has(id),
      shares: Number(p.shares_count),
      shared: shared.has(id),
      comments: commentsByPost.get(id) ?? [],
    };
  });
}

export async function presentPost(row, viewer) {
  const list = await presentPosts([row], viewer);
  return list[0];
}

export const NOTIFICATION_TEXTS = {
  like: 'a aimé votre publication',
  comment: 'a commenté votre publication',
  follow: 'a commencé à vous suivre',
  message: 'vous a envoyé un message',
  welcome: 'Bienvenue sur UniConnect ! Complétez votre profil pour gagner en visibilité.',
};

/** Crée une notification (jamais pour soi-même) et envoie l'e-mail correspondant si accepté. */
export async function notify(recipientId, type, actorId = null, postId = null, req = null) {
  if (actorId !== null && Number(actorId) === Number(recipientId)) {
    return;
  }
  await q('INSERT INTO notifications (user_id, actor_id, type, post_id) VALUES (?, ?, ?, ?)', [
    recipientId,
    actorId,
    type,
    postId,
  ]);

  if (!['comment', 'follow', 'message'].includes(type) || !mailEnabled()) {
    return;
  }
  const recipient = await findUser(recipientId);
  const actor = actorId ? await findUser(actorId) : null;
  if (!recipient || !actor || !Number(recipient.email_notifications)) {
    return;
  }
  const site = String(await setting('siteName'));
  const text = `${fullName(actor)} ${NOTIFICATION_TEXTS[type]}.`;
  await sendMail(
    recipient.email,
    `${site} — ${text}`,
    `Bonjour ${recipient.first_name},\n\n${text}\n\nConnectez-vous pour y répondre : ${appUrl(req)}/dashboard.html\n\n` +
      `Vous recevez cet e-mail car les notifications par e-mail sont activées dans vos paramètres ${site}.`,
  );
}
