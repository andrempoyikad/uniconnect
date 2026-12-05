/* ==========================================================================
 * UniConnect — discover.js
 * Recherche des étudiants (discover.html) : annuaire paginé et filtré côté serveur,
 * filtres université / filière / année, filtre « Mes abonnements ».
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, escapeHtml, avatarHtml, verifiedIcon } = UC;

  const els = {
    search: document.getElementById('discoverSearch'),
    university: document.getElementById('filterUniversity'),
    faculty: document.getElementById('filterFaculty'),
    year: document.getElementById('filterYear'),
    followingChip: document.querySelector('[data-filter-following]'),
    clearSearch: document.querySelector('[data-clear-search]'),
    grid: document.querySelector('[data-discover-grid]'),
    empty: document.querySelector('[data-discover-empty]'),
    count: document.querySelector('[data-results-count]'),
    paginationWrap: document.querySelector('[data-discover-pagination]'),
    moreBtn: document.querySelector('[data-discover-more]'),
  };

  /** Critères courants de recherche. */
  const state = { q: '', university: '', faculty: '', year: '', following: false, page: 1, limit: 24 };
  let users = [];
  let total = 0;
  let hasMore = false;
  let loading = false;

  /* ---------------------------------------------------------------------- */
  /* Options des filtres                                                    */
  /* ---------------------------------------------------------------------- */
  function fillSelect(select, values) {
    values.forEach((v) => {
      const option = document.createElement('option');
      option.value = v;
      option.textContent = v;
      select.appendChild(option);
    });
  }

  async function initFilters() {
    try {
      const opts = await api.get('meta/options?scope=directory');
      fillSelect(els.university, opts.universities || []);
      fillSelect(els.faculty, opts.faculties || []);
      fillSelect(els.year, opts.years || []);
    } catch { /* options facultatives */ }

    const params = new URLSearchParams(window.location.search);
    if (params.get('q')) {
      state.q = params.get('q');
      els.search.value = state.q;
    }
    if (window.location.hash === '#abonnements') {
      setFollowing(true);
    }
  }

  function setFollowing(on) {
    state.following = on;
    els.followingChip.setAttribute('aria-pressed', String(on));
    const link = document.querySelector('[data-sidebar-following]');
    if (link) {
      link.classList.toggle('active', on);
      if (on) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (on !== (window.location.hash === '#abonnements')) {
      history.replaceState(null, '', on ? '#abonnements' : window.location.pathname + window.location.search);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Chargement & rendu                                                     */
  /* ---------------------------------------------------------------------- */
  function cardTemplate(user) {
    const following = UC.follows.isFollowing(user.id);
    return `<div class="col-12 col-sm-6 col-xl-4">
      <article class="uc-card student-card">
        <a href="profile.html?id=${user.id}" tabindex="-1" aria-hidden="true">${avatarHtml(user, 'lg', 'avatar-ring')}</a>
        <h3><a href="profile.html?id=${user.id}">${escapeHtml(user.fullName)}</a> ${verifiedIcon(user)}</h3>
        <p class="student-username">@${escapeHtml(user.username)}</p>
        ${user.university ? `<p class="student-meta"><i class="bi bi-building"></i> ${escapeHtml(user.university)}</p>` : ''}
        ${user.faculty || user.year ? `<p class="student-meta"><i class="bi bi-journal-bookmark"></i> ${escapeHtml([user.faculty, user.year].filter(Boolean).join(' • '))}</p>` : ''}
        ${user.bio ? `<p class="student-bio">${escapeHtml(user.bio)}</p>` : ''}
        <div class="student-badges"><span class="badge-soft"><i class="bi bi-people"></i> ${UC.plural(user.followers || 0, 'abonné')}</span></div>
        <div class="student-actions">
          <a class="btn btn-outline-brand btn-sm" href="profile.html?id=${user.id}"><i class="bi bi-eye"></i> Voir le profil</a>
          <button type="button" class="btn ${following ? 'btn-outline-brand' : 'btn-brand'} btn-sm" data-follow="${user.id}" data-follow-name="${escapeHtml(user.fullName)}" aria-pressed="${following}" aria-label="${following ? 'Ne plus suivre' : 'Suivre'} ${escapeHtml(user.fullName)}">${following ? '<i class="bi bi-check2"></i> Abonné' : '<i class="bi bi-person-plus"></i> Suivre'}</button>
        </div>
      </article>
    </div>`;
  }

  function render() {
    els.grid.innerHTML = users.map(cardTemplate).join('');
    els.empty.hidden = users.length > 0 || loading;
    els.count.textContent = `${total} étudiant${total > 1 ? 's' : ''} trouvé${total > 1 ? 's' : ''}${state.following ? ' dans vos abonnements' : ''}`;
    els.clearSearch.hidden = !state.q;
    if (els.paginationWrap) {
      els.paginationWrap.hidden = !hasMore;
    }
    UC.paintFollowButtons();
  }

  async function fetchUsers(append = false) {
    if (loading) return;
    loading = true;
    if (!append) {
      state.page = 1;
      els.count.textContent = 'Recherche en cours…';
    } else if (els.moreBtn) {
      UC.forms.setLoading(els.moreBtn, true, 'Chargement…');
    }

    try {
      const qs = new URLSearchParams({
        page: String(state.page),
        limit: String(state.limit),
      });
      if (state.q.trim()) qs.set('q', state.q.trim());
      if (state.university) qs.set('university', state.university);
      if (state.faculty) qs.set('faculty', state.faculty);
      if (state.year) qs.set('year', state.year);
      if (state.following) qs.set('following', '1');

      const data = await api.get(`users?${qs.toString()}`);
      users = append ? [...users, ...data.users] : data.users;
      total = Number(data.total || 0);
      hasMore = Boolean(data.hasMore);
      render();
    } catch (err) {
      els.count.textContent = err.message;
    } finally {
      loading = false;
      if (els.moreBtn) UC.forms.setLoading(els.moreBtn, false);
    }
  }

  function reset() {
    state.q = '';
    state.university = '';
    state.faculty = '';
    state.year = '';
    els.search.value = '';
    els.university.value = '';
    els.faculty.value = '';
    els.year.value = '';
    setFollowing(false);
    fetchUsers(false);
  }

  /* ---------------------------------------------------------------------- */
  /* Événements                                                             */
  /* ---------------------------------------------------------------------- */
  function debounce(fn, delay = 200) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); };
  }

  function initEvents() {
    els.search.addEventListener('input', debounce(() => { state.q = els.search.value; fetchUsers(false); }));
    els.clearSearch.addEventListener('click', () => { state.q = ''; els.search.value = ''; els.search.focus(); fetchUsers(false); });
    els.university.addEventListener('change', () => { state.university = els.university.value; fetchUsers(false); });
    els.faculty.addEventListener('change', () => { state.faculty = els.faculty.value; fetchUsers(false); });
    els.year.addEventListener('change', () => { state.year = els.year.value; fetchUsers(false); });
    els.followingChip.addEventListener('click', () => { setFollowing(!state.following); fetchUsers(false); });
    document.querySelectorAll('[data-reset-filters]').forEach((b) => b.addEventListener('click', reset));
    if (els.moreBtn) {
      els.moreBtn.addEventListener('click', () => {
        if (!hasMore || loading) return;
        state.page += 1;
        fetchUsers(true);
      });
    }
    const sideLink = document.querySelector('[data-sidebar-following]');
    if (sideLink) {
      sideLink.addEventListener('click', (e) => {
        e.preventDefault();
        setFollowing(true);
        fetchUsers(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
    document.addEventListener('uc:follow', (e) => {
      const u = users.find((x) => x.id === e.detail.id);
      if (u) u.followers = e.detail.followers;
      if (state.following && !e.detail.following) {
        users = users.filter((x) => x.id !== e.detail.id);
        total = Math.max(0, total - 1);
      }
      render();
    });
  }

  async function init() {
    if (!els.grid) return;
    await initFilters();
    initEvents();
    await fetchUsers(false);
    UC.onHash('messages', () => UC.modals.open('messages'));
    UC.onHash('parametres', () => UC.modals.open('settings'));
  }

  UC.ready.then(init);
})();
