/* ==========================================================================
 * UniConnect — dashboard.js
 * Fil d'actualité (dashboard.html) : publications paginées (filtre par hashtag),
 * composeur, suggestions, chiffres de la communauté, tendances.
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, escapeHtml, formatNumber, avatarHtml, verifiedIcon, toast } = UC;

  const els = {
    list: document.querySelector('[data-posts-list]'),
    composerForm: document.getElementById('composerForm'),
    suggestions: document.querySelector('[data-suggestions-list]'),
    trends: document.querySelector('[data-trends-list]'),
  };

  /** Hashtag sélectionné depuis la carte « Tendances » (null = toutes les publications). */
  let feedFilter = null;
  let posts = [];
  let hasMore = false;
  let nextCursor = null;
  let loadingMore = false;

  /* ---------------------------------------------------------------------- */
  /* Publications                                                            */
  /* ---------------------------------------------------------------------- */
  function filterBarHtml() {
    if (!feedFilter) return '';
    return `<div class="uc-card d-flex align-items-center gap-2 px-3 py-2 fs-sm" role="status">
      <i class="bi bi-funnel text-brand"></i>
      <span>Publications contenant <strong>${escapeHtml(feedFilter)}</strong></span>
      <button type="button" class="btn-close ms-auto" data-clear-filter aria-label="Retirer le filtre"></button>
    </div>`;
  }

  function loadMoreHtml() {
    if (!hasMore) return '';
    return `<div class="text-center py-2">
      <button type="button" class="btn btn-outline-brand" data-load-more-feed ${loadingMore ? 'disabled' : ''}>
        ${loadingMore ? '<span class="spinner-uc" aria-hidden="true"></span> Chargement…' : 'Charger plus de publications'}
      </button>
    </div>`;
  }

  function renderFeed() {
    let html = filterBarHtml();
    if (!posts.length) {
      html += `<div class="uc-card empty-state">
        <div class="empty-state-icon"><i class="bi bi-newspaper"></i></div>
        <h3>${feedFilter ? 'Aucune publication pour ce sujet' : 'Aucune publication pour le moment'}</h3>
        <p>${feedFilter ? `Personne n'a encore publié avec le sujet ${escapeHtml(feedFilter)}.` : 'Soyez le premier à partager quelque chose avec votre communauté, ou suivez d’autres étudiants !'}</p>
        ${feedFilter
          ? '<button type="button" class="btn btn-outline-brand" data-clear-filter>Voir toutes les publications</button>'
          : '<button type="button" class="btn btn-brand" data-focus-composer>Créer une publication</button>'}
      </div>`;
    } else {
      html += posts.map((p) => UC.postViews.template(p)).join('');
      html += loadMoreHtml();
    }
    els.list.innerHTML = html;
  }

  async function loadFeed() {
    nextCursor = null;
    hasMore = false;
    els.list.innerHTML = `${filterBarHtml()}<div class="uc-card empty-state py-4"><span class="spinner-uc" aria-hidden="true"></span><p class="mt-2 mb-0">Chargement du fil…</p></div>`;
    try {
      const qs = new URLSearchParams({ limit: '20' });
      if (feedFilter) qs.set('tag', feedFilter);
      const data = await api.get(`feed?${qs.toString()}`);
      posts = data.posts;
      hasMore = Boolean(data.hasMore);
      nextCursor = data.nextCursor || null;
      renderFeed();
      await scrollToHashPost();
    } catch (err) {
      els.list.innerHTML = `<div class="uc-card empty-state">
        <div class="empty-state-icon"><i class="bi bi-wifi-off"></i></div>
        <h3>Impossible de charger le fil</h3><p>${escapeHtml(err.message)}</p>
        <button type="button" class="btn btn-brand" data-reload-feed>Réessayer</button></div>`;
    }
  }

  async function loadMoreFeed() {
    if (!hasMore || !nextCursor || loadingMore) return;
    loadingMore = true;
    renderFeed();
    try {
      const qs = new URLSearchParams({ limit: '20', before: String(nextCursor) });
      if (feedFilter) qs.set('tag', feedFilter);
      const data = await api.get(`feed?${qs.toString()}`);
      const existingIds = new Set(posts.map((p) => p.id));
      posts.push(...data.posts.filter((p) => !existingIds.has(p.id)));
      hasMore = Boolean(data.hasMore);
      nextCursor = data.nextCursor || null;
    } catch (err) {
      UC.showError(err);
    } finally {
      loadingMore = false;
      renderFeed();
    }
  }

  function highlightCard(card) {
    setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
    card.classList.add('post-highlight');
    setTimeout(() => card.classList.remove('post-highlight'), 2500);
  }

  /** Lien profond vers une publication (…dashboard.html#post-12), y compris hors première page. */
  async function scrollToHashPost() {
    const match = window.location.hash.match(/^#post-(\d+)$/);
    if (!match) return;
    const postId = Number(match[1]);
    let card = els.list.querySelector(`[data-post-id="${postId}"]`);
    if (card) {
      highlightCard(card);
      return;
    }
    if (feedFilter) return;

    try {
      const { post } = await api.get(`posts/${postId}`);
      if (!posts.some((p) => p.id === post.id)) {
        posts.unshift(post);
        renderFeed();
      }
      card = els.list.querySelector(`[data-post-id="${post.id}"]`);
      if (card) highlightCard(card);
    } catch {
      toast("Cette publication n'est plus disponible.", 'info');
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Suggestions, tendances, statistiques                                    */
  /* ---------------------------------------------------------------------- */
  async function renderSuggestions() {
    try {
      const { users } = await api.get('users/suggestions');
      if (!users.length) {
        els.suggestions.innerHTML = `<div class="empty-state py-4">
          <div class="empty-state-icon"><i class="bi bi-people"></i></div>
          <h3>Aucune suggestion pour le moment</h3>
          <p>Découvrez d'autres étudiants grâce à la recherche.</p>
          <a class="btn btn-soft btn-sm" href="discover.html">Découvrir des étudiants</a>
        </div>`;
        return;
      }
      els.suggestions.innerHTML = users.map((u) => `
        <div class="suggestion">
          <a href="profile.html?id=${u.id}" tabindex="-1" aria-hidden="true">${avatarHtml(u, 'md')}</a>
          <div class="suggestion-info">
            <p class="suggestion-name"><a href="profile.html?id=${u.id}">${escapeHtml(u.fullName)}</a> ${verifiedIcon(u)}</p>
            <p class="suggestion-sub">${escapeHtml([u.faculty, u.university].filter(Boolean).join(' • ') || `@${u.username}`)}</p>
          </div>
          <button type="button" class="btn btn-brand btn-sm" data-follow="${u.id}" data-follow-name="${escapeHtml(u.fullName)}" aria-pressed="false" aria-label="Suivre ${escapeHtml(u.fullName)}">Suivre</button>
        </div>`).join('');
      UC.paintFollowButtons();
    } catch (err) {
      els.suggestions.innerHTML = `<p class="notifications-empty">${escapeHtml(err.message)}</p>`;
    }
  }

  async function renderTrends() {
    try {
      const { trends } = await api.get('trends');
      els.trends.innerHTML = trends.length
        ? trends.map((t) => `
          <a href="#" class="trend-item ${t.tag === feedFilter ? 'active' : ''}" data-trend="${escapeHtml(t.tag)}">
            <div class="trend-tag">${escapeHtml(t.tag)}</div>
            <div class="trend-meta">${UC.plural(t.posts, 'publication')}</div>
          </a>`).join('')
        : '<p class="notifications-empty">Aucun hashtag ces 30 derniers jours. Ajoutez un #sujet à vos publications !</p>';
    } catch (err) {
      els.trends.innerHTML = '';
    }
  }

  async function renderCommunityStats() {
    try {
      const stats = await api.get('stats');
      document.querySelectorAll('[data-community]').forEach((el) => { el.textContent = formatNumber(stats[el.dataset.community]); });
    } catch (err) { /* chiffres non essentiels */ }
  }

  /* ---------------------------------------------------------------------- */
  /* Initialisation                                                         */
  /* ---------------------------------------------------------------------- */
  function init() {
    if (!els.list) return;

    UC.postViews.bindInteractions(els.list);
    UC.composer.bind(els.composerForm, {
      onPublished: (post) => {
        if (feedFilter) { feedFilter = null; loadFeed(); } else { posts.unshift(post); renderFeed(); }
        renderTrends();
        renderCommunityStats();
        toast('Votre publication est en ligne.', 'success');
      },
    });

    els.list.addEventListener('click', (e) => {
      if (e.target.closest('[data-clear-filter]')) { feedFilter = null; loadFeed(); renderTrends(); }
      if (e.target.closest('[data-focus-composer]')) els.composerForm.querySelector('textarea').focus();
      if (e.target.closest('[data-reload-feed]')) loadFeed();
      if (e.target.closest('[data-load-more-feed]')) loadMoreFeed();
    });

    els.trends.addEventListener('click', (e) => {
      const item = e.target.closest('[data-trend]');
      if (!item) return;
      e.preventDefault();
      feedFilter = feedFilter === item.dataset.trend ? null : item.dataset.trend;
      loadFeed();
      renderTrends();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    document.addEventListener('uc:posts-changed', (e) => {
      posts = posts.filter((p) => p.id !== e.detail.id);
      if (!posts.length) renderFeed();
    });
    window.addEventListener('hashchange', () => { scrollToHashPost(); });

    loadFeed();
    renderSuggestions();
    renderTrends();
    renderCommunityStats();

    UC.onHash('messages', () => UC.modals.open('messages'));
    UC.onHash('parametres', () => UC.modals.open('settings'));
  }

  UC.ready.then(init);
})();
