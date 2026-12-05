/* ==========================================================================
 * UniConnect — main.js
 * --------------------------------------------------------------------------
 * Socle partagé par toutes les pages, exposé via `window.UC` :
 *   api            appels à l'API Node.js (/api/…) avec jeton CSRF
 *   ready          Promise résolue quand la session est chargée (et la page autorisée)
 *   currentUser    utilisateur connecté (ou null)
 *   formats        escapeHtml, timeAgo, formatDate, formatNumber, initials…
 *   avatarHtml     <img> ou initiales de secours
 *   toast          notifications visuelles (succès / erreur / info)
 *   confirm        boîte de dialogue de confirmation (Promise)
 *   forms          validation, erreurs serveur, bascule mot de passe, robustesse
 *   follows        abonnements + boutons [data-follow]
 *   postViews      rendu d'une publication + interactions (J'aime, commenter, partager, menu)
 *   composer       composeur (texte + image) → UC.composer.bind(form)
 *   notifications  menu déroulant des notifications
 *   modals         modales « Paramètres », « Messages », visionneuse d'image
 *
 * Pages privées :  <body data-requires-auth>  (redirection vers la connexion)
 * Administration : <body data-requires-auth data-requires-role="admin,moderator">
 * ========================================================================== */
(function () {
  'use strict';

  const API_BASE = 'api';
  const state = { csrf: null, user: null, followingIds: new Set(), site: {} };

  /* ---------------------------------------------------------------------- */
  /* 1. Appels à l'API                                                      */
  /* ---------------------------------------------------------------------- */
  class ApiError extends Error {
    constructor(status, message, fields) {
      super(message);
      this.status = status;
      this.fields = fields || {};
    }
  }

  function applySession(data) {
    if (!data || typeof data !== 'object') return;
    if (data.csrf) state.csrf = data.csrf;
    if ('user' in data && (data.user === null || data.user.settings)) state.user = data.user;
    if (Array.isArray(data.followingIds)) state.followingIds = new Set(data.followingIds.map(Number));
    if (data.site) state.site = data.site;
  }

  async function request(path, { method = 'GET', body, form, retry = true } = {}) {
    const headers = { Accept: 'application/json' };
    const options = { method, headers, credentials: 'same-origin' };
    if (method !== 'GET') {
      if (!state.csrf) await loadSession();
      headers['X-CSRF-Token'] = state.csrf;
    }
    if (form) options.body = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }

    let response;
    try {
      response = await fetch(`${API_BASE}/${path}`, options);
    } catch (e) {
      throw new ApiError(0, 'Le serveur est injoignable. Vérifiez votre connexion puis réessayez.');
    }
    let data = null;
    try { data = await response.json(); } catch (e) { /* réponse vide ou non JSON */ }

    if (!response.ok) {
      // Jeton CSRF expiré : on recharge la session puis on rejoue la requête une fois.
      if (response.status === 419 && retry) { await loadSession(); return request(path, { method, body, form, retry: false }); }
      if (response.status === 401 && document.body.hasAttribute('data-requires-auth')) redirectToLogin();
      throw new ApiError(response.status, (data && data.error) || `Erreur ${response.status}`, data && data.fields);
    }
    applySession(data);
    return data || {};
  }

  const api = {
    get: (path) => request(path),
    post: (path, body = {}) => request(path, { method: 'POST', body }),
    put: (path, body = {}) => request(path, { method: 'PUT', body }),
    del: (path) => request(path, { method: 'DELETE' }),
    upload: (path, form) => request(path, { method: 'POST', form }),
  };

  async function loadSession() {
    const data = await request('auth/me');
    applySession(data);
    return data;
  }

  function redirectToLogin() {
    const next = window.location.pathname.split('/').pop() + window.location.search + window.location.hash;
    window.location.replace(`login.html?next=${encodeURIComponent(next)}`);
  }

  /* ---------------------------------------------------------------------- */
  /* 2. Utilisateur courant                                                 */
  /* ---------------------------------------------------------------------- */
  const currentUser = () => state.user;
  const isStaff = (u = state.user) => !!u && (u.role === 'admin' || u.role === 'moderator');

  function setCurrentUser(user) {
    state.user = user;
    paintCurrentUser();
  }

  function profileCompletion(user = state.user) {
    if (!user) return 0;
    const checks = [user.avatar, user.cover, user.bio, user.university, user.faculty, user.year, user.skills && user.skills.length];
    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }

  /* ---------------------------------------------------------------------- */
  /* 3. Formats & échappement                                               */
  /* ---------------------------------------------------------------------- */
  const escapeHtml = (str) => String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const initials = (name) => String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  function timeAgo(iso) {
    const diff = Math.max(0, Date.now() - new Date(iso).getTime());
    const min = Math.floor(diff / 60000);
    if (min < 1) return "À l'instant";
    if (min < 60) return `Il y a ${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return `Il y a ${h} h`;
    const d = Math.floor(h / 24);
    if (d === 1) return 'Hier';
    if (d < 7) return `Il y a ${d} j`;
    return formatDate(iso);
  }

  function formatDate(iso, opts) {
    if (!iso) return '';
    return new Date(iso).toLocaleDateString('fr-FR', opts || { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function formatTime(iso) {
    const date = new Date(iso);
    const today = new Date();
    return date.toDateString() === today.toDateString()
      ? date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  }

  const formatNumber = (n) => Number(n || 0).toLocaleString('fr-FR');
  const plural = (n, singular, pluralForm = `${singular}s`) => `${n} ${n > 1 ? pluralForm : singular}`;

  /** Renvoie le HTML d'un avatar (image ou initiales si absente). */
  function avatarHtml(user, size = 'md', extraClass = '') {
    const name = user ? user.fullName : 'Utilisateur';
    const cls = `avatar avatar-${size} ${extraClass}`.trim();
    if (!user || !user.avatar) return `<span class="${cls} avatar-fallback" aria-hidden="true">${escapeHtml(initials(name))}</span>`;
    return `<img src="${escapeHtml(user.avatar)}" alt="Photo de ${escapeHtml(name)}" class="${cls}" loading="lazy" data-avatar-name="${escapeHtml(name)}">`;
  }

  /** Si une image d'avatar ne charge pas, on la remplace par les initiales. */
  function watchAvatarErrors() {
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.classList.contains('avatar')) return;
      const span = document.createElement('span');
      span.className = `${img.className} avatar-fallback`;
      span.setAttribute('aria-hidden', 'true');
      span.textContent = initials(img.dataset.avatarName || img.alt);
      if (img.hasAttribute('data-current-avatar')) span.setAttribute('data-current-avatar', '');
      img.replaceWith(span);
    }, true);
  }

  const verifiedIcon = (user) => (user && user.verified ? '<i class="bi bi-patch-check-fill verified" title="Profil vérifié" aria-label="Profil vérifié"></i>' : '');

  /* ---------------------------------------------------------------------- */
  /* 4. Notifications visuelles (toasts) & confirmation                     */
  /* ---------------------------------------------------------------------- */
  const TOAST_ICONS = { success: 'bi-check-circle-fill', danger: 'bi-x-circle-fill', warning: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };

  function toast(message, type = 'success') {
    let container = document.getElementById('uc-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'uc-toast-container';
      container.className = 'toast-container position-fixed top-0 end-0 p-3';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast uc-toast ${type}`;
    el.setAttribute('role', type === 'danger' ? 'alert' : 'status');
    el.setAttribute('aria-live', type === 'danger' ? 'assertive' : 'polite');
    el.innerHTML = `<div class="uc-toast-body"><i class="bi ${TOAST_ICONS[type] || TOAST_ICONS.info}"></i><span class="flex-grow-1">${escapeHtml(message)}</span><button type="button" class="btn-close" data-bs-dismiss="toast" aria-label="Fermer"></button></div>`;
    container.appendChild(el);
    el.addEventListener('hidden.bs.toast', () => el.remove());
    bootstrap.Toast.getOrCreateInstance(el, { delay: type === 'danger' ? 6000 : 3800 }).show();
  }

  /** Affiche l'erreur d'un appel API (toast). */
  const showError = (error) => toast(error && error.message ? error.message : 'Une erreur est survenue.', 'danger');

  /**
   * Boîte de confirmation accessible (modale Bootstrap injectée à la volée).
   * Avec `choices`, affiche une liste déroulante et renvoie la valeur choisie (ou null).
   * @returns {Promise<boolean|string|null>}
   */
  function confirmDialog({ title = 'Confirmer l’action', message = '', confirmText = 'Confirmer', cancelText = 'Annuler', danger = false, choices = null, choiceLabel = '' } = {}) {
    return new Promise((resolve) => {
      let modalEl = document.getElementById('uc-confirm-modal');
      if (!modalEl) {
        modalEl = document.createElement('div');
        modalEl.id = 'uc-confirm-modal';
        modalEl.className = 'modal fade';
        modalEl.tabIndex = -1;
        modalEl.setAttribute('aria-hidden', 'true');
        modalEl.innerHTML = `
          <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content">
              <div class="modal-header"><h2 class="modal-title" data-confirm-title></h2><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fermer"></button></div>
              <div class="modal-body"><p data-confirm-message></p>
                <div data-confirm-choice hidden><label class="form-label" for="ucConfirmSelect" data-confirm-choice-label></label><select class="form-select" id="ucConfirmSelect"></select></div>
              </div>
              <div class="modal-footer"><button type="button" class="btn btn-outline-brand" data-confirm-cancel></button><button type="button" class="btn" data-confirm-ok></button></div>
            </div>
          </div>`;
        document.body.appendChild(modalEl);
      }
      modalEl.querySelector('[data-confirm-title]').textContent = title;
      modalEl.querySelector('[data-confirm-message]').textContent = message;
      const choiceBox = modalEl.querySelector('[data-confirm-choice]');
      const select = choiceBox.querySelector('select');
      choiceBox.hidden = !choices;
      if (choices) {
        modalEl.querySelector('[data-confirm-choice-label]').textContent = choiceLabel;
        select.innerHTML = choices.map((c) => `<option>${escapeHtml(c)}</option>`).join('');
      }
      const ok = modalEl.querySelector('[data-confirm-ok]');
      ok.textContent = confirmText;
      ok.className = `btn ${danger ? 'btn-danger-solid' : 'btn-brand'}`;
      modalEl.querySelector('[data-confirm-cancel]').textContent = cancelText;
      const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
      let settled = false;
      const done = (val) => { if (settled) return; settled = true; modal.hide(); resolve(val); };
      ok.onclick = () => done(choices ? select.value : true);
      modalEl.querySelector('[data-confirm-cancel]').onclick = () => done(choices ? null : false);
      modalEl.querySelector('.btn-close').onclick = () => done(choices ? null : false);
      modalEl.addEventListener('hidden.bs.modal', () => done(choices ? null : false), { once: true });
      modal.show();
    });
  }

  /* ---------------------------------------------------------------------- */
  /* 5. Formulaires : validation, erreurs serveur, mot de passe             */
  /* ---------------------------------------------------------------------- */
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function fieldLabel(el) {
    if (el.dataset.label) return el.dataset.label;
    if (el.id) {
      const label = document.querySelector(`label[for="${el.id}"]`);
      if (label) return label.textContent.trim();
    }
    return el.name || 'Ce champ';
  }

  function markInvalid(el, message) {
    el.classList.add('is-invalid');
    el.setAttribute('aria-invalid', 'true');
    let fb = el.parentElement.querySelector('.invalid-feedback');
    if (!fb) {
      fb = document.createElement('div');
      fb.className = 'invalid-feedback';
      el.parentElement.appendChild(fb);
    }
    fb.textContent = message;
  }

  function clearInvalid(el) {
    el.classList.remove('is-invalid');
    el.removeAttribute('aria-invalid');
  }

  /** Valide un champ selon ses attributs HTML (required, type, minlength, pattern, data-match). */
  function validateElement(el) {
    clearInvalid(el);
    const label = fieldLabel(el);
    const value = (el.value || '').trim();
    let msg = '';
    if (el.type === 'checkbox') {
      if (el.required && !el.checked) msg = el.dataset.requiredMessage || 'Cette case doit être cochée pour continuer.';
    } else if (el.required && !value) {
      msg = `Le champ « ${label} » est obligatoire.`;
    } else if (value && el.type === 'email' && !EMAIL_RE.test(value)) {
      msg = 'Veuillez saisir une adresse e-mail valide (ex. : prenom.nom@universite.cd).';
    } else if (value && el.minLength > 0 && value.length < el.minLength) {
      msg = `Le champ « ${label} » doit contenir au moins ${el.minLength} caractères.`;
    } else if (value && el.pattern && !(new RegExp(`^(?:${el.pattern})$`, 'u')).test(value)) {
      msg = el.dataset.patternMessage || `Le format du champ « ${label} » est invalide.`;
    } else if (value && el.dataset.match) {
      const other = document.querySelector(el.dataset.match);
      if (other && other.value !== el.value) msg = el.dataset.matchMessage || 'Les valeurs saisies ne correspondent pas.';
    }
    if (msg) markInvalid(el, msg);
    return !msg;
  }

  /** Valide tous les champs contraints d'un formulaire ; renvoie true si tout est valide. */
  function validateForm(form) {
    const fields = Array.from(form.querySelectorAll('[required], [type="email"], [minlength], [pattern], [data-match]'))
      .filter((el) => !el.disabled && el.type !== 'hidden');
    const invalid = fields.filter((el) => !validateElement(el));
    if (invalid.length) invalid[0].focus();
    return invalid.length === 0;
  }

  /** Affiche sous les champs concernés les erreurs renvoyées par le serveur. Renvoie true si au moins une a été placée. */
  function showServerErrors(form, error) {
    let placed = false;
    Object.entries((error && error.fields) || {}).forEach(([name, message]) => {
      const el = form.querySelector(`[name="${name}"]`);
      if (el) { markInvalid(el, message); if (!placed) el.focus(); placed = true; }
    });
    return placed;
  }

  function initFormLiveValidation(root = document) {
    root.addEventListener('input', (e) => { if (e.target.matches('input, textarea, select')) clearInvalid(e.target); });
    root.addEventListener('change', (e) => { if (e.target.matches('input, select')) clearInvalid(e.target); });
  }

  /** Boutons œil : affiche / masque le mot de passe ciblé par data-toggle-password="#id". */
  function initPasswordToggles(root = document) {
    root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      if (btn.dataset.ucBound) return;
      btn.dataset.ucBound = '1';
      btn.addEventListener('click', () => {
        const input = document.querySelector(btn.dataset.togglePassword);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.setAttribute('aria-pressed', String(show));
        btn.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
        btn.innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}"></i>`;
        input.focus({ preventScroll: true });
      });
    });
  }

  /** Indicateur de robustesse du mot de passe (0 → 4). */
  function bindPasswordStrength(input, barEl, labelEl) {
    if (!input || !barEl) return;
    const levels = [
      { w: 0, c: 'var(--uc-danger)', t: '' },
      { w: 25, c: 'var(--uc-danger)', t: 'Faible' },
      { w: 50, c: 'var(--uc-warning)', t: 'Moyen' },
      { w: 75, c: 'var(--uc-info)', t: 'Bon' },
      { w: 100, c: 'var(--uc-success)', t: 'Fort' },
    ];
    input.addEventListener('input', () => {
      const v = input.value;
      let score = 0;
      if (v.length >= 8) score++;
      if (v.length >= 12) score++;
      if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
      if (/\d/.test(v)) score++;
      if (/[^A-Za-z0-9]/.test(v)) score++;
      const level = Math.min(4, score);
      barEl.style.width = `${levels[level].w}%`;
      barEl.style.backgroundColor = levels[level].c;
      barEl.parentElement.setAttribute('aria-valuenow', String(level));
      if (labelEl) labelEl.textContent = v ? `Robustesse : ${levels[level].t}` : '';
    });
  }

  /** Passe un bouton en état « chargement » (spinner) puis le restaure. */
  function setLoading(button, loading, label = '') {
    if (!button) return;
    if (loading) {
      button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner-uc" aria-hidden="true"></span> ${escapeHtml(label)}`;
    } else {
      button.disabled = false;
      if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    }
  }

  const forms = { validateForm, validateElement, markInvalid, clearInvalid, showServerErrors, initFormLiveValidation, initPasswordToggles, bindPasswordStrength, setLoading };

  /* ---------------------------------------------------------------------- */
  /* 6. Abonnements + boutons « Suivre »                                    */
  /* ---------------------------------------------------------------------- */
  const follows = {
    list() { return Array.from(state.followingIds); },
    isFollowing(id) { return state.followingIds.has(Number(id)); },
    /** Bascule l'abonnement ; renvoie { following, followers }. */
    async toggle(id) {
      const result = await api.post(`users/${Number(id)}/follow`);
      document.dispatchEvent(new CustomEvent('uc:follow', { detail: { id: Number(id), following: result.following, followers: result.followers } }));
      paintFollowButtons();
      return result;
    },
  };

  function paintFollowButtons() {
    document.querySelectorAll('[data-follow]').forEach((btn) => {
      const following = follows.isFollowing(btn.dataset.follow);
      btn.setAttribute('aria-pressed', String(following));
      btn.innerHTML = following ? '<i class="bi bi-check2"></i> Abonné' : '<i class="bi bi-person-plus"></i> Suivre';
      btn.classList.toggle('btn-brand', !following);
      btn.classList.toggle('btn-outline-brand', following);
    });
    document.querySelectorAll('[data-following-count]').forEach((el) => {
      const n = state.followingIds.size;
      el.textContent = n;
      el.hidden = n === 0;
    });
  }

  function initFollowButtons() {
    document.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-follow]');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      try {
        const { following } = await follows.toggle(btn.dataset.follow);
        const name = btn.dataset.followName || 'cet étudiant';
        toast(following ? `Vous suivez désormais ${name}.` : `Vous ne suivez plus ${name}.`, following ? 'success' : 'info');
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    });
    paintFollowButtons();
  }

  /* ---------------------------------------------------------------------- */
  /* 7. Rendu d'une publication + interactions                              */
  /* ---------------------------------------------------------------------- */
  const REPORT_REASONS = ['Spam ou publicité', 'Contenu inapproprié', 'Harcèlement ou propos haineux', 'Fausse information', 'Autre'];

  function postUrl(id) {
    return new URL(`dashboard.html#post-${id}`, window.location.href).href;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { return false; }
  }

  const postViews = {
    commentHtml(c) {
      const author = c.author;
      const name = author ? author.fullName : 'Étudiant';
      const link = author ? `profile.html?id=${author.id}` : '#';
      return `<div class="comment">${avatarHtml(author, 'sm')}<div class="comment-body"><a class="comment-name" href="${link}">${escapeHtml(name)}</a><p class="comment-text">${escapeHtml(c.text)}</p><span class="comment-time">${timeAgo(c.createdAt)}</span></div></div>`;
    },
    statsHtml(post) {
      return {
        likes: post.likes > 0 ? `<i class="bi bi-hand-thumbs-up-fill"></i> ${formatNumber(post.likes)}` : 'Aucun J\'aime',
        shares: `<span>${plural(post.comments.length, 'commentaire')}</span><span>${plural(post.shares || 0, 'partage')}</span>`,
      };
    },
    template(post) {
      const author = post.author || { id: 0, fullName: 'Étudiant' };
      const profileUrl = `profile.html?id=${author.id}`;
      const stats = this.statsHtml(post);
      const menu = post.isMine
        ? `<li><button type="button" class="dropdown-item" data-post-action="copy-link"><i class="bi bi-link-45deg"></i> Copier le lien</button></li>
           <li><button type="button" class="dropdown-item danger" data-post-action="delete"><i class="bi bi-trash3"></i> Supprimer la publication</button></li>`
        : `<li><button type="button" class="dropdown-item" data-post-action="copy-link"><i class="bi bi-link-45deg"></i> Copier le lien</button></li>
           <li><button type="button" class="dropdown-item" data-post-action="hide"><i class="bi bi-eye-slash"></i> Masquer la publication</button></li>
           <li><button type="button" class="dropdown-item danger" data-post-action="report"><i class="bi bi-flag"></i> Signaler</button></li>`;
      return `
        <article class="post uc-card" id="post-${post.id}" data-post-id="${post.id}" aria-labelledby="post-author-${post.id}">
          <header class="post-header">
            <a href="${profileUrl}" tabindex="-1" aria-hidden="true">${avatarHtml(author, 'md')}</a>
            <div class="post-author">
              <a href="${profileUrl}" class="post-author-name" id="post-author-${post.id}">${escapeHtml(author.fullName)} ${verifiedIcon(author)}</a>
              <span class="post-meta">${timeAgo(post.createdAt)} <i class="bi bi-dot"></i> <i class="bi ${author.isPrivate ? 'bi-people' : 'bi-globe2'}" title="${author.isPrivate ? 'Abonnés' : 'Public'}" aria-label="${author.isPrivate ? 'Visible par les abonnés' : 'Public'}"></i></span>
            </div>
            <div class="dropdown post-menu">
              <button class="icon-btn sm" type="button" data-bs-toggle="dropdown" aria-haspopup="true" aria-expanded="false" aria-label="Options de la publication"><i class="bi bi-three-dots"></i></button>
              <ul class="dropdown-menu dropdown-menu-end">${menu}</ul>
            </div>
          </header>
          ${post.text ? `<p class="post-text">${escapeHtml(post.text)}</p>` : ''}
          ${post.image ? `<img class="post-image" src="${escapeHtml(post.image)}" alt="${escapeHtml(post.imageAlt || 'Image de la publication')}" loading="lazy">` : ''}
          <div class="post-stats">
            <span class="likes-count">${stats.likes}</span>
            <span class="shares-count">${stats.shares}</span>
          </div>
          <div class="post-actions">
            <button type="button" class="post-action ${post.liked ? 'liked' : ''}" data-like aria-pressed="${!!post.liked}" aria-label="${post.liked ? 'Retirer mon J\'aime' : 'J\'aime'}"><i class="bi ${post.liked ? 'bi-hand-thumbs-up-fill' : 'bi-hand-thumbs-up'}"></i> <span>J'aime</span></button>
            <button type="button" class="post-action" data-comment-toggle aria-expanded="false" aria-controls="comments-${post.id}"><i class="bi bi-chat-square-text"></i> <span>Commenter</span></button>
            <button type="button" class="post-action" data-share><i class="bi bi-share"></i> <span>Partager</span></button>
          </div>
          <section class="post-comments" id="comments-${post.id}" hidden aria-label="Commentaires">
            <div class="comments-list">${post.comments.map((c) => this.commentHtml(c)).join('')}</div>
            <form class="comment-form" data-comment-form>
              ${avatarHtml(state.user, 'sm')}
              <input class="form-control" type="text" name="comment" placeholder="Écrire un commentaire…" aria-label="Écrire un commentaire" maxlength="300" autocomplete="off">
              <button class="icon-btn sm" type="submit" aria-label="Envoyer le commentaire"><i class="bi bi-send"></i></button>
            </form>
          </section>
        </article>`;
    },
    /** Met à jour compteurs, bouton J'aime et commentaires d'une carte existante. */
    updateCard(post) {
      document.querySelectorAll(`[data-post-id="${post.id}"]`).forEach((card) => {
        const stats = this.statsHtml(post);
        card.querySelector('.likes-count').innerHTML = stats.likes;
        card.querySelector('.shares-count').innerHTML = stats.shares;
        const likeBtn = card.querySelector('[data-like]');
        likeBtn.classList.toggle('liked', post.liked);
        likeBtn.setAttribute('aria-pressed', String(post.liked));
        likeBtn.setAttribute('aria-label', post.liked ? 'Retirer mon J\'aime' : 'J\'aime');
        likeBtn.querySelector('i').className = `bi ${post.liked ? 'bi-hand-thumbs-up-fill' : 'bi-hand-thumbs-up'}`;
        card.querySelector('.comments-list').innerHTML = post.comments.map((c) => this.commentHtml(c)).join('');
      });
    },
    removeCard(card, id, action) {
      card.classList.add('removing');
      setTimeout(() => {
        card.remove();
        document.dispatchEvent(new CustomEvent('uc:posts-changed', { detail: { id, action } }));
      }, 300);
    },
    async menuAction(action, id, card) {
      if (action === 'copy-link') {
        toast(await copyText(postUrl(id)) ? 'Lien de la publication copié.' : postUrl(id), 'info');
        return;
      }
      if (action === 'hide') {
        const ok = await confirmDialog({ title: 'Masquer cette publication ?', message: 'Elle n’apparaîtra plus dans votre fil. Les autres étudiants la verront toujours.', confirmText: 'Masquer' });
        if (!ok) return;
        await api.post(`posts/${id}/hide`);
        this.removeCard(card, id, 'hide');
        toast('Publication masquée de votre fil.', 'info');
        return;
      }
      if (action === 'delete') {
        const ok = await confirmDialog({ title: 'Supprimer cette publication ?', message: 'Elle sera définitivement supprimée, avec ses commentaires et ses J’aime.', confirmText: 'Supprimer', danger: true });
        if (!ok) return;
        await api.del(`posts/${id}`);
        this.removeCard(card, id, 'delete');
        toast('Publication supprimée.', 'success');
        return;
      }
      if (action === 'report') {
        const reason = await confirmDialog({ title: 'Signaler cette publication', message: 'Le signalement sera transmis à l’équipe de modération.', confirmText: 'Signaler', danger: true, choices: REPORT_REASONS, choiceLabel: 'Motif du signalement' });
        if (!reason) return;
        const res = await api.post(`posts/${id}/report`, { reason });
        toast(res.message || 'Publication signalée.', 'success');
      }
    },
    /** Branche les interactions (délégation) sur un conteneur de publications. */
    bindInteractions(root) {
      root.addEventListener('click', async (e) => {
        const card = e.target.closest('[data-post-id]');
        if (!card) return;
        const id = Number(card.dataset.postId);
        try {
          const like = e.target.closest('[data-like]');
          if (like) {
            like.disabled = true;
            try { this.updateCard((await api.post(`posts/${id}/like`)).post); } finally { like.disabled = false; }
            return;
          }
          const toggle = e.target.closest('[data-comment-toggle]');
          if (toggle) {
            const section = card.querySelector('.post-comments');
            const show = section.hidden;
            section.hidden = !show;
            toggle.setAttribute('aria-expanded', String(show));
            if (show) section.querySelector('input').focus();
            return;
          }
          if (e.target.closest('[data-share]')) {
            const copied = await copyText(postUrl(id));
            this.updateCard((await api.post(`posts/${id}/share`)).post);
            toast(copied ? 'Lien copié : collez-le pour partager la publication.' : postUrl(id), copied ? 'success' : 'info');
            return;
          }
          const action = e.target.closest('[data-post-action]');
          if (action) await this.menuAction(action.dataset.postAction, id, card);
        } catch (err) {
          showError(err);
        }
      });
      root.addEventListener('submit', async (e) => {
        const form = e.target.closest('[data-comment-form]');
        if (!form) return;
        e.preventDefault();
        const card = form.closest('[data-post-id]');
        const input = form.querySelector('input');
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        const button = form.querySelector('button');
        button.disabled = true;
        try {
          const { post } = await api.post(`posts/${card.dataset.postId}/comments`, { text });
          input.value = '';
          this.updateCard(post);
          const last = card.querySelector('.comments-list').lastElementChild;
          if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch (err) {
          showError(err);
        } finally {
          button.disabled = false;
        }
      });
    },
  };

  /* ---------------------------------------------------------------------- */
  /* 8. Composeur (texte + image)                                           */
  /*    Formulaire attendu : textarea[name=postText], input[type=file][name=postImage],
          conteneur [data-composer-preview], bouton submit.                     */
  /* ---------------------------------------------------------------------- */
  /** Vérifie le fichier image choisi (type, taille) ; renvoie le File ou null. */
  function readImageFile(input) {
    const file = input.files && input.files[0];
    if (!file) return null;
    const maxMb = state.site.maxImageSize || 5;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { toast('Format non pris en charge : JPG, PNG, WebP ou GIF uniquement.', 'danger'); input.value = ''; return null; }
    if (file.size > maxMb * 1024 * 1024) { toast(`Image trop lourde : ${maxMb} Mo maximum.`, 'danger'); input.value = ''; return null; }
    return file;
  }

  const composer = {
    bind(form, { onPublished } = {}) {
      const textarea = form.querySelector('[name="postText"]');
      const imageInput = form.querySelector('[name="postImage"]');
      const preview = form.querySelector('[data-composer-preview]');
      const publish = form.querySelector('button[type="submit"]');
      let pending = null; // { file, url }

      const update = () => { publish.disabled = !(textarea.value.trim() || pending); };
      const renderPreview = () => {
        preview.hidden = !pending;
        preview.innerHTML = pending
          ? `<div class="preview-thumb"><img src="${pending.url}" alt="Aperçu de ${escapeHtml(pending.file.name)}"><button type="button" class="remove-preview" data-remove-preview aria-label="Retirer l'image"><i class="bi bi-x-lg"></i></button></div>`
          : '';
      };
      const reset = () => {
        if (pending) URL.revokeObjectURL(pending.url);
        pending = null;
        imageInput.value = '';
        renderPreview();
        update();
      };

      textarea.addEventListener('input', update);
      imageInput.addEventListener('change', () => {
        const file = readImageFile(imageInput);
        if (!file) return;
        if (pending) URL.revokeObjectURL(pending.url);
        pending = { file, url: URL.createObjectURL(file) };
        renderPreview();
        update();
      });
      preview.addEventListener('click', (e) => { if (e.target.closest('[data-remove-preview]')) reset(); });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = textarea.value.trim();
        if (!text && !pending) { textarea.focus(); return; }
        const data = new FormData();
        data.append('text', text);
        if (pending) data.append('image', pending.file);
        setLoading(publish, true, 'Publication…');
        try {
          const { post } = await api.upload('posts', data);
          textarea.value = '';
          reset();
          if (onPublished) onPublished(post);
        } catch (err) {
          showError(err);
        } finally {
          setLoading(publish, false);
          update();
        }
      });
      update();
    },
  };

  /* ---------------------------------------------------------------------- */
  /* 9. Notifications                                                       */
  /* ---------------------------------------------------------------------- */
  const NOTIF_ICONS = { like: 'bi-hand-thumbs-up', comment: 'bi-chat-square-text', follow: 'bi-person-plus', message: 'bi-envelope', welcome: 'bi-megaphone' };
  const NOTIF_CLASSES = { like: 'like', comment: 'comment', follow: 'follow', message: 'comment', welcome: 'system' };
  let notificationItems = [];

  async function refreshNotifications() {
    if (!state.user || !document.querySelector('[data-notifications-list]')) return;
    if (document.visibilityState === 'hidden') return;
    try {
      const data = await api.get('notifications');
      notificationItems = data.notifications;
      renderNotifications(data.unread);
    } catch (e) { /* silencieux : nouvel essai au prochain cycle */ }
  }

  function renderNotifications(unread) {
    const listEl = document.querySelector('[data-notifications-list]');
    if (!listEl) return;
    document.querySelectorAll('[data-notifications-count]').forEach((b) => { b.hidden = unread === 0; b.textContent = unread; });
    const label = document.querySelector('[data-unread-label]');
    if (label) label.textContent = unread ? plural(unread, 'non lue', 'non lues') : 'Tout est lu';
    listEl.innerHTML = notificationItems.length ? notificationItems.map((n) => `
      <button type="button" class="notification-item ${n.read ? '' : 'unread'}" data-notification="${n.id}">
        <span class="notification-icon ${NOTIF_CLASSES[n.type] || 'system'}"><i class="bi ${NOTIF_ICONS[n.type] || 'bi-bell'}"></i></span>
        <span class="flex-grow-1"><span class="notification-text">${n.actor ? `<strong>${escapeHtml(n.actor.fullName)}</strong> ` : ''}${escapeHtml(n.text)}</span><span class="notification-time d-block">${timeAgo(n.createdAt)}</span></span>
        ${n.read ? '' : '<span class="notification-unread-dot" aria-label="Non lue"></span>'}
      </button>`).join('') : '<p class="notifications-empty">Aucune notification pour le moment.</p>';
  }

  function openNotificationTarget(n) {
    if (n.type === 'message' && n.actor) { modals.open('messages', { userId: n.actor.id }); return; }
    if (n.postId) {
      if (n.postAvailable === false) {
        toast("Cette publication n'est plus disponible.", 'info');
        return;
      }
      if (/dashboard\.html$/.test(window.location.pathname)) window.location.hash = `post-${n.postId}`;
      else window.location.href = `dashboard.html#post-${n.postId}`;
      return;
    }
    if (n.type === 'follow' && n.actor) { window.location.href = `profile.html?id=${n.actor.id}`; return; }
    if (n.type === 'welcome') window.location.href = 'profile.html#modifier';
  }

  function initNotifications() {
    const listEl = document.querySelector('[data-notifications-list]');
    if (!listEl) return;
    refreshNotifications();
    setInterval(refreshNotifications, 60000);
    listEl.addEventListener('click', async (e) => {
      const item = e.target.closest('[data-notification]');
      if (!item) return;
      const n = notificationItems.find((x) => x.id === Number(item.dataset.notification));
      if (!n) return;
      if (!n.read) { try { await api.post(`notifications/${n.id}/read`); } catch (err) { /* ignore */ } }
      await refreshNotifications();
      openNotificationTarget(n);
    });
    document.querySelectorAll('[data-mark-all-read]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await api.post('notifications/read-all');
        await refreshNotifications();
        toast('Toutes les notifications ont été marquées comme lues.', 'success');
      } catch (err) { showError(err); }
    }));
    document.querySelectorAll('[data-open-notifications]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const toggle = document.getElementById('notificationsToggle');
      if (!toggle) return;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      bootstrap.Dropdown.getOrCreateInstance(toggle).show();
    }));
  }

  /* ---------------------------------------------------------------------- */
  /* 10. Modales partagées : Paramètres, Messages, visionneuse d'image       */
  /* ---------------------------------------------------------------------- */
  const modals = {
    _ensure(id, html) {
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.className = 'modal fade';
        el.tabIndex = -1;
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = html;
        document.body.appendChild(el);
      }
      return el;
    },
    open(name, options) {
      if (name === 'settings') return this.openSettings();
      if (name === 'messages') return this.openMessages(options);
      return null;
    },
    openSettings() {
      const el = this._ensure('uc-settings-modal', `
        <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable">
          <div class="modal-content">
            <form id="ucSettingsForm" novalidate>
              <div class="modal-header"><h2 class="modal-title"><i class="bi bi-gear me-2 text-brand"></i>Paramètres</h2><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fermer"></button></div>
              <div class="modal-body">
                <h3 class="settings-section-title mt-0">Confidentialité et notifications</h3>
                <div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" role="switch" id="setEmail" name="emailNotifications"><label class="form-check-label" for="setEmail">Recevoir par e-mail les nouveaux commentaires, abonnés et messages</label></div>
                <div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" role="switch" id="setPrivate" name="privateAccount"><label class="form-check-label" for="setPrivate">Compte privé (publications visibles par mes abonnés uniquement)</label></div>
                <div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" role="switch" id="setUniversity" name="showUniversity"><label class="form-check-label" for="setUniversity">Afficher mon université sur mon profil</label></div>
                <h3 class="settings-section-title">Changer de mot de passe</h3>
                <p class="input-hint">Laissez vide pour conserver votre mot de passe actuel.</p>
                <div class="mb-2"><label class="form-label" for="setCurrentPassword">Mot de passe actuel</label><input class="form-control" type="password" id="setCurrentPassword" name="currentPassword" autocomplete="current-password"></div>
                <div class="mb-2"><label class="form-label" for="setNewPassword">Nouveau mot de passe</label><input class="form-control" type="password" id="setNewPassword" name="newPassword" minlength="8" autocomplete="new-password" data-label="Nouveau mot de passe"></div>
                <div><label class="form-label" for="setConfirmPassword">Confirmer le nouveau mot de passe</label><input class="form-control" type="password" id="setConfirmPassword" name="confirmPassword" autocomplete="new-password" data-match="#setNewPassword" data-match-message="Les mots de passe ne correspondent pas."></div>
              </div>
              <div class="modal-footer"><button type="button" class="btn btn-outline-brand" data-bs-dismiss="modal">Annuler</button><button type="submit" class="btn btn-brand">Enregistrer</button></div>
            </form>
          </div>
        </div>`);
      const form = el.querySelector('#ucSettingsForm');
      const s = (state.user && state.user.settings) || {};
      form.emailNotifications.checked = !!s.emailNotifications;
      form.privateAccount.checked = !!s.privateAccount;
      form.showUniversity.checked = !!s.showUniversity;
      ['currentPassword', 'newPassword', 'confirmPassword'].forEach((n) => { form[n].value = ''; clearInvalid(form[n]); });
      if (!form.dataset.ucBound) {
        form.dataset.ucBound = '1';
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!validateForm(form)) return;
          const changePassword = form.currentPassword.value || form.newPassword.value || form.confirmPassword.value;
          if (changePassword && !form.currentPassword.value) { markInvalid(form.currentPassword, 'Saisissez votre mot de passe actuel.'); return; }
          if (changePassword && !form.newPassword.value) { markInvalid(form.newPassword, 'Saisissez le nouveau mot de passe.'); return; }
          const submit = form.querySelector('[type="submit"]');
          setLoading(submit, true, 'Enregistrement…');
          try {
            const { user } = await api.put('me/settings', {
              emailNotifications: form.emailNotifications.checked,
              privateAccount: form.privateAccount.checked,
              showUniversity: form.showUniversity.checked,
            });
            setCurrentUser(user);
            if (changePassword) {
              await api.post('auth/password', { currentPassword: form.currentPassword.value, newPassword: form.newPassword.value, confirmPassword: form.confirmPassword.value });
            }
            bootstrap.Modal.getInstance(el).hide();
            toast(changePassword ? 'Paramètres et mot de passe enregistrés.' : 'Vos paramètres ont été enregistrés.', 'success');
          } catch (err) {
            if (!showServerErrors(form, err)) showError(err);
          } finally {
            setLoading(submit, false);
          }
        });
      }
      bootstrap.Modal.getOrCreateInstance(el).show();
      return el;
    },
    async openMessages({ userId = null } = {}) {
      const el = this._ensure('uc-messages-modal', `
        <div class="modal-dialog modal-dialog-centered modal-lg">
          <div class="modal-content">
            <div class="modal-header"><h2 class="modal-title"><i class="bi bi-chat-dots me-2 text-brand"></i>Messages</h2><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fermer"></button></div>
            <div class="modal-body">
              <div class="chat-layout">
                <div class="chat-list" role="tablist" aria-label="Conversations" data-chat-list></div>
                <div class="chat-thread">
                  <div class="chat-messages" data-chat-messages aria-live="polite"></div>
                  <form class="chat-form" data-chat-form>
                    <input class="form-control" type="text" name="message" placeholder="Écrire un message…" aria-label="Écrire un message" maxlength="1000" autocomplete="off">
                    <button class="icon-btn" type="submit" aria-label="Envoyer"><i class="bi bi-send"></i></button>
                  </form>
                </div>
              </div>
            </div>
          </div>
        </div>`);
      const listEl = el.querySelector('[data-chat-list]');
      const threadEl = el.querySelector('[data-chat-messages]');
      const form = el.querySelector('[data-chat-form]');
      const input = form.querySelector('input');
      const chat = el._chat || (el._chat = { conversations: [], activeId: null, timer: null });

      const renderList = () => {
        listEl.innerHTML = chat.conversations.map((c) => `
          <button type="button" role="tab" data-chat-user="${c.user.id}" class="${c.user.id === chat.activeId ? 'active' : ''}" aria-selected="${c.user.id === chat.activeId}">
            ${avatarHtml(c.user, 'sm')}<span class="text-truncate"><strong>${escapeHtml(c.user.fullName)}${c.unread ? ` <span class="badge-soft">${c.unread}</span>` : ''}</strong><small>${escapeHtml(c.last ? c.last.text : 'Nouvelle conversation')}</small></span>
          </button>`).join('') || '<p class="notifications-empty">Aucune conversation. Écrivez à un étudiant depuis son profil.</p>';
      };
      const renderThread = (messages) => {
        if (chat.activeId === null) { threadEl.innerHTML = '<p class="notifications-empty">Sélectionnez une conversation.</p>'; return; }
        threadEl.innerHTML = messages.length
          ? messages.map((m) => `<div class="chat-bubble ${m.from}">${escapeHtml(m.text)}<small>${escapeHtml(formatTime(m.createdAt))}</small></div>`).join('')
          : '<p class="notifications-empty">Dites bonjour 👋 — aucun message pour le moment.</p>';
        threadEl.scrollTop = threadEl.scrollHeight;
      };
      const loadThread = async () => {
        if (chat.activeId === null) { renderThread([]); return; }
        const data = await api.get(`messages/${chat.activeId}`);
        renderThread(data.messages);
        const conv = chat.conversations.find((c) => c.user.id === chat.activeId);
        if ((conv && conv.unread) || data.markedRead) {
          if (conv) conv.unread = 0;
          renderList();
          refreshNotifications();
        }
      };
      const loadConversations = async () => {
        const data = await api.get('messages');
        chat.conversations = data.conversations;
        if (chat.activeId !== null && !chat.conversations.some((c) => c.user.id === chat.activeId)) {
          const profile = await api.get(`users/${chat.activeId}`);
          chat.conversations.unshift({ user: profile.user, last: null, unread: 0 });
        }
        renderList();
      };

      if (!listEl.dataset.ucBound) {
        listEl.dataset.ucBound = '1';
        listEl.addEventListener('click', async (e) => {
          const btn = e.target.closest('[data-chat-user]');
          if (!btn) return;
          chat.activeId = Number(btn.dataset.chatUser);
          renderList();
          try { await loadThread(); } catch (err) { showError(err); }
          input.focus();
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const text = input.value.trim();
          if (!text || chat.activeId === null) return;
          input.disabled = true;
          try {
            await api.post(`messages/${chat.activeId}`, { text });
            input.value = '';
            await loadConversations();
            await loadThread();
          } catch (err) {
            showError(err);
          } finally {
            input.disabled = false;
            input.focus();
          }
        });
        el.addEventListener('shown.bs.modal', () => {
          clearInterval(chat.timer);
          chat.timer = setInterval(() => {
            if (document.visibilityState === 'hidden') return;
            loadConversations().then(loadThread).catch(() => {});
          }, 8000);
        });
        el.addEventListener('hidden.bs.modal', () => clearInterval(chat.timer));
      }

      chat.activeId = userId ? Number(userId) : null;
      threadEl.innerHTML = '<p class="notifications-empty">Chargement…</p>';
      bootstrap.Modal.getOrCreateInstance(el).show();
      try {
        await loadConversations();
        if (chat.activeId === null && chat.conversations.length) chat.activeId = chat.conversations[0].user.id;
        renderList();
        await loadThread();
      } catch (err) {
        showError(err);
      }
      return el;
    },
    /** Visionneuse plein écran pour les photos du profil. */
    lightbox(src, alt = '') {
      const el = this._ensure('uc-lightbox-modal', `
        <div class="modal-dialog modal-dialog-centered modal-xl">
          <div class="modal-content lightbox">
            <div class="modal-body p-0 position-relative">
              <img data-lightbox-img class="img-fluid rounded-3 w-100" src="" alt="">
              <button type="button" class="icon-btn white position-absolute top-0 end-0 m-2" data-bs-dismiss="modal" aria-label="Fermer"><i class="bi bi-x-lg"></i></button>
            </div>
          </div>
        </div>`);
      const img = el.querySelector('[data-lightbox-img]');
      img.src = src;
      img.alt = alt;
      bootstrap.Modal.getOrCreateInstance(el).show();
      return el;
    },
  };

  /* ---------------------------------------------------------------------- */
  /* 11. Déconnexion, menu latéral mobile, affichage de l'utilisateur        */
  /* ---------------------------------------------------------------------- */
  async function logout() {
    try { await api.post('auth/logout'); } catch (e) { /* on redirige quand même */ }
    window.location.href = 'index.html';
  }

  function closeSidebars() {
    document.querySelectorAll('.app-sidebar.open, .admin-sidebar.open').forEach((s) => s.classList.remove('open'));
    document.querySelectorAll('[data-toggle-sidebar]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    const bd = document.querySelector('.sidebar-backdrop');
    if (bd) bd.classList.remove('show');
  }

  function toggleSidebar(selector, force) {
    const sidebar = document.querySelector(selector);
    if (!sidebar) return;
    const open = typeof force === 'boolean' ? force : !sidebar.classList.contains('open');
    sidebar.classList.toggle('open', open);
    document.querySelectorAll(`[data-toggle-sidebar="${selector}"]`).forEach((b) => b.setAttribute('aria-expanded', String(open)));
    let backdrop = document.querySelector('.sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('button');
      backdrop.type = 'button';
      backdrop.className = 'sidebar-backdrop';
      backdrop.setAttribute('aria-label', 'Fermer le menu');
      document.body.appendChild(backdrop);
    }
    backdrop.classList.toggle('show', open);
  }

  function initGlobalEvents() {
    document.addEventListener('click', (e) => {
      const opener = e.target.closest('[data-toggle-sidebar]');
      if (opener) { e.preventDefault(); toggleSidebar(opener.dataset.toggleSidebar); return; }
      if (e.target.closest('[data-close-sidebar], .sidebar-backdrop')) { e.preventDefault(); closeSidebars(); return; }
      if (e.target.closest('[data-logout]')) { e.preventDefault(); logout(); return; }
      const modalTrigger = e.target.closest('[data-open-modal]');
      if (modalTrigger) { e.preventDefault(); modals.open(modalTrigger.dataset.openModal); }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSidebars(); });
  }

  /** Remplace un emplacement [data-current-avatar] par l'avatar de l'utilisateur. */
  function paintAvatarSlot(el, user) {
    const size = (el.className.match(/avatar-(xs|sm|md|lg|xl)\b/) || [])[1] || 'md';
    const extra = el.className.split(/\s+/).filter((c) => c && c !== 'avatar' && c !== 'avatar-fallback' && !/^avatar-(xs|sm|md|lg|xl)$/.test(c)).join(' ');
    const wrapper = document.createElement('div');
    wrapper.innerHTML = avatarHtml(user, size, extra);
    const fresh = wrapper.firstElementChild;
    fresh.setAttribute('data-current-avatar', '');
    el.replaceWith(fresh);
  }

  /** Remplit les emplacements [data-current-*] et [data-site-*] ; affiche / masque les blocs selon la session. */
  function paintCurrentUser() {
    const me = state.user;
    document.querySelectorAll('[data-auth-only]').forEach((el) => { el.hidden = !me; });
    document.querySelectorAll('[data-guest-only]').forEach((el) => { el.hidden = !!me; });
    document.querySelectorAll('[data-staff-only]').forEach((el) => { el.hidden = !isStaff(me); });
    paintSite();
    if (!me) return;
    document.querySelectorAll('[data-current-avatar]').forEach((el) => paintAvatarSlot(el, me));
    document.querySelectorAll('[data-current-name]').forEach((el) => { el.textContent = me.firstName; });
    document.querySelectorAll('[data-current-fullname]').forEach((el) => { el.textContent = me.fullName; });
    document.querySelectorAll('[data-current-username]').forEach((el) => { el.textContent = `@${me.username}`; });
    document.querySelectorAll('[data-current-role]').forEach((el) => { el.textContent = [me.faculty, me.year].filter(Boolean).join(' • ') || 'Profil à compléter'; });
    document.querySelectorAll('[data-current-role-label]').forEach((el) => { el.textContent = me.role === 'admin' ? 'Administrateur' : me.role === 'moderator' ? 'Modérateur' : 'Étudiant'; });
    document.querySelectorAll('[data-composer-placeholder]').forEach((el) => { el.placeholder = `Quoi de neuf, ${me.firstName} ?`; });
    document.querySelectorAll('[data-profile-completion]').forEach((el) => { el.style.width = `${profileCompletion(me)}%`; });
    document.querySelectorAll('[data-completion-label]').forEach((el) => { el.textContent = `${profileCompletion(me)} % complété`; });
  }

  /** Coordonnées de la plateforme (paramètres administrateur) ; un bloc vide est masqué. */
  function paintSite() {
    const site = state.site || {};
    const map = { 'site-email': site.contactEmail, 'site-phone': site.contactPhone, 'site-address': site.contactAddress, 'site-hours': site.openingHours };
    Object.entries(map).forEach(([key, value]) => {
      document.querySelectorAll(`[data-${key}]`).forEach((el) => {
        el.textContent = value || '';
        const box = el.closest('[data-site-block]');
        if (box) box.hidden = !value;
      });
    });
  }

  /** Exécute `cb` si le hash courant correspond (et à chaque changement de hash). */
  function onHash(hash, cb) {
    const run = () => { if (window.location.hash === `#${hash}`) cb(); };
    run();
    window.addEventListener('hashchange', run);
  }

  function showBootError(error) {
    document.body.classList.add('uc-ready');
    const box = document.createElement('div');
    box.id = 'uc-boot-error';
    box.className = 'alert alert-danger-uc m-3';
    box.setAttribute('role', 'alert');
    box.innerHTML = `<i class="bi bi-x-circle-fill"></i><span>${escapeHtml(error.message)} <button type="button" class="btn btn-sm btn-outline-brand ms-2" data-boot-retry>Réessayer</button></span>`;
    box.querySelector('[data-boot-retry]').addEventListener('click', () => window.location.reload());
    document.body.prepend(box);
  }

  /* ---------------------------------------------------------------------- */
  /* 12. Initialisation                                                     */
  /* ---------------------------------------------------------------------- */
  const domReady = new Promise((resolve) => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resolve, { once: true });
    else resolve();
  });

  const ready = (async () => {
    watchAvatarErrors();
    await domReady;
    try {
      await loadSession();
    } catch (error) {
      showBootError(error);
      throw error;
    }
    const body = document.body;
    const roles = (body.dataset.requiresRole || '').split(',').filter(Boolean);
    if (body.hasAttribute('data-requires-auth') && !state.user) {
      redirectToLogin();
      return new Promise(() => {}); // la page ne s'initialise pas
    }
    if (roles.length && !roles.includes(state.user.role)) {
      window.location.replace('dashboard.html');
      return new Promise(() => {});
    }
    initGlobalEvents();
    initPasswordToggles();
    initFormLiveValidation();
    if (state.user) {
      initFollowButtons();
      initNotifications();
    }
    paintCurrentUser();
    body.classList.add('uc-ready');
    return state.user;
  })();
  ready.catch(() => {});

  window.UC = {
    api,
    ApiError,
    ready,
    loadSession,
    currentUser,
    setCurrentUser,
    isStaff,
    site: () => state.site,
    profileCompletion,
    escapeHtml,
    initials,
    timeAgo,
    formatDate,
    formatTime,
    formatNumber,
    plural,
    avatarHtml,
    verifiedIcon,
    toast,
    showError,
    confirm: confirmDialog,
    forms,
    readImageFile,
    follows,
    paintFollowButtons,
    postViews,
    REPORT_REASONS,
    composer,
    refreshNotifications,
    modals,
    logout,
    onHash,
    toggleSidebar,
    closeSidebars,
    paintCurrentUser,
  };
})();
