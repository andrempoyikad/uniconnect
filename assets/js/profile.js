/* ==========================================================================
 * UniConnect — profile.js
 * Profil utilisateur (profile.html) :
 *   - profil personnel OU profil d'un autre étudiant (profile.html?id=7)
 *   - onglets Publications (paginées) / Photos / À propos
 *   - modale « Modifier le profil » (avec gestion propre des aperçus)
 *   - signalement d'un profil utilisateur
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, escapeHtml, formatNumber, formatDate, avatarHtml, verifiedIcon, toast } = UC;

  const params = new URLSearchParams(window.location.search);
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  let profile = null; // réponse de GET users/{id}
  let posts = [];
  let hasMorePosts = false;
  let nextPostsCursor = null;

  const user = () => profile.user;
  const isOwn = () => profile.isOwn;

  /* ---------------------------------------------------------------------- */
  /* Affichage du profil                                                    */
  /* ---------------------------------------------------------------------- */
  function renderNotFound(message) {
    $('.app-main').innerHTML = `<div class="uc-card empty-state">
      <div class="empty-state-icon"><i class="bi bi-person-x"></i></div>
      <h3>Profil introuvable</h3>
      <p>${escapeHtml(message || "Cet étudiant n'existe pas ou n'est plus inscrit sur UniConnect.")}</p>
      <a class="btn btn-brand" href="discover.html"><i class="bi bi-compass"></i> Découvrir des étudiants</a>
    </div>`;
  }

  function paintStats() {
    $('[data-profile-posts]').textContent = formatNumber(profile.stats.posts);
    $('[data-profile-followers]').textContent = formatNumber(profile.stats.followers);
    $('[data-profile-following]').textContent = formatNumber(profile.stats.following);
  }

  function paintProfile() {
    const u = user();
    $$('[data-own-only]').forEach((el) => { el.hidden = !isOwn(); });
    $$('[data-other-only]').forEach((el) => { el.hidden = isOwn(); });

    $('[data-profile-avatar]').innerHTML = avatarHtml(u, 'xl');
    const cover = $('[data-profile-cover]');
    cover.hidden = !u.cover;
    if (u.cover) cover.src = u.cover;

    $('[data-profile-fullname]').textContent = u.fullName;
    $('[data-profile-verified]').innerHTML = verifiedIcon(u);
    $('[data-profile-username]').textContent = `@${u.username}`;
    const meta = [u.faculty ? `Étudiant en ${u.faculty}` : '', u.university, u.year].filter(Boolean);
    $('[data-profile-meta]').textContent = meta.length ? meta.join(' • ') : (isOwn() ? 'Complétez votre profil : université, filière, année.' : '');
    $('[data-profile-bio]').textContent = u.bio || (isOwn() ? 'Ajoutez une courte biographie pour vous présenter.' : '');
    paintStats();

    $('[data-about-university]').textContent = u.university || '—';
    $('[data-about-faculty]').textContent = u.faculty || '—';
    $('[data-about-year]').textContent = u.year || '—';
    $('[data-own-row]').hidden = !u.email;
    $('[data-about-email]').textContent = u.email || '—';
    $('[data-about-joined]').textContent = formatDate(u.joined);
    $('[data-about-bio]').textContent = u.bio || 'Aucune biographie renseignée.';
    $('[data-about-skills]').innerHTML = u.skills && u.skills.length
      ? u.skills.map((s) => `<span class="skill-chip">${escapeHtml(s)}</span>`).join('')
      : '<span class="text-muted-uc fs-sm">Aucune compétence renseignée.</span>';

    document.title = `${u.fullName} (@${u.username}) — UniConnect`;
    const sideLink = $('.sidebar-nav a[href="profile.html"]');
    if (sideLink && !isOwn()) { sideLink.classList.remove('active'); sideLink.removeAttribute('aria-current'); }
  }

  function paintFollowButton() {
    const btn = $('[data-follow-user]');
    if (!btn || isOwn()) return;
    const following = profile.isFollowing;
    btn.setAttribute('aria-pressed', String(following));
    btn.innerHTML = following ? '<i class="bi bi-check2"></i> Abonné' : '<i class="bi bi-person-plus"></i> Suivre';
    btn.classList.toggle('btn-brand', !following);
    btn.classList.toggle('btn-soft', following);
  }

  /* ---------------------------------------------------------------------- */
  /* Onglets                                                                */
  /* ---------------------------------------------------------------------- */
  function activateTab(name) {
    $$('.profile-tab').forEach((b) => {
      const on = b.dataset.profileTab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $$('[data-tab-panel]').forEach((p) => { p.hidden = p.dataset.tabPanel !== name; });
  }

  function initTabs() {
    $$('.profile-tab').forEach((b) => b.addEventListener('click', () => activateTab(b.dataset.profileTab)));
    const requested = params.get('tab');
    if (requested && $(`[data-profile-tab="${requested}"]`)) activateTab(requested);
  }

  /* ---------------------------------------------------------------------- */
  /* Publications & photos                                                  */
  /* ---------------------------------------------------------------------- */
  function renderPosts() {
    const box = $('[data-profile-posts-list]');
    const moreWrap = $('[data-profile-more-wrap]');
    if (profile.postsLocked) {
      box.innerHTML = `<div class="uc-card empty-state">
        <div class="empty-state-icon"><i class="bi bi-lock"></i></div>
        <h3>Ce compte est privé</h3>
        <p>Abonnez-vous à ${escapeHtml(user().firstName)} pour voir ses publications.</p>
      </div>`;
      if (moreWrap) moreWrap.hidden = true;
    } else {
      box.innerHTML = posts.length
        ? posts.map((p) => UC.postViews.template(p)).join('')
        : `<div class="uc-card empty-state">
            <div class="empty-state-icon"><i class="bi bi-newspaper"></i></div>
            <h3>Aucune publication</h3>
            <p>${isOwn() ? 'Partagez votre première publication avec la communauté !' : `${escapeHtml(user().firstName)} n'a encore rien publié.`}</p>
            ${isOwn() ? '<button type="button" class="btn btn-brand" data-focus-composer>Créer une publication</button>' : ''}
          </div>`;
      if (moreWrap) moreWrap.hidden = !hasMorePosts;
    }
    $('[data-profile-posts-badge]').textContent = formatNumber(profile.stats.posts);
  }

  function renderPhotos() {
    const items = [];
    if (user().cover) items.push({ src: user().cover, alt: 'Photo de couverture', likes: null, comments: null });
    posts.forEach((p) => { if (p.image) items.push({ src: p.image, alt: p.imageAlt || 'Image d’une publication', likes: p.likes, comments: p.comments.length }); });
    $('[data-profile-photos]').innerHTML = items.map((i) => `
      <button type="button" class="photo-item" data-photo-src="${escapeHtml(i.src)}" data-photo-alt="${escapeHtml(i.alt)}" aria-label="Agrandir : ${escapeHtml(i.alt)}">
        <img src="${escapeHtml(i.src)}" alt="${escapeHtml(i.alt)}" loading="lazy">
        ${i.likes === null ? '' : `<span class="photo-overlay"><span><i class="bi bi-heart-fill"></i> ${i.likes}</span><span><i class="bi bi-chat-square-text"></i> ${i.comments}</span></span>`}
      </button>`).join('');
    $('[data-photos-empty]').hidden = items.length > 0;
  }

  async function loadProfile(id) {
    const [p, list] = await Promise.all([api.get(`users/${id}`), api.get(`users/${id}/posts?limit=20`)]);
    profile = p;
    posts = list.posts;
    hasMorePosts = Boolean(list.hasMore);
    nextPostsCursor = list.nextCursor || null;
  }

  async function loadMorePosts() {
    if (!hasMorePosts || !nextPostsCursor) return;
    const btn = $('[data-profile-more]');
    UC.forms.setLoading(btn, true, 'Chargement…');
    try {
      const list = await api.get(`users/${user().id}/posts?limit=20&before=${nextPostsCursor}`);
      const seen = new Set(posts.map((p) => p.id));
      posts.push(...list.posts.filter((p) => !seen.has(p.id)));
      hasMorePosts = Boolean(list.hasMore);
      nextPostsCursor = list.nextCursor || null;
      renderPosts();
      renderPhotos();
    } catch (err) {
      UC.showError(err);
    } finally {
      UC.forms.setLoading(btn, false);
    }
  }

  function renderAll() {
    paintProfile();
    paintFollowButton();
    renderPosts();
    renderPhotos();
  }

  /* ---------------------------------------------------------------------- */
  /* Modale d'édition                                                       */
  /* ---------------------------------------------------------------------- */
  function fillDatalist(id, values) {
    const list = document.getElementById(id);
    if (list) list.innerHTML = values.map((v) => `<option value="${escapeHtml(v)}"></option>`).join('');
  }

  function bindImageInput(input, preview, getFallbackSrc, onChange) {
    let objectUrl = null;
    const revoke = () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    input.addEventListener('change', () => {
      const file = UC.readImageFile(input);
      revoke();
      if (!file) {
        onChange(null);
        const fallback = getFallbackSrc();
        preview.hidden = !fallback;
        if (fallback) preview.src = fallback;
        else preview.removeAttribute('src');
        return;
      }
      objectUrl = URL.createObjectURL(file);
      preview.src = objectUrl;
      preview.hidden = false;
      onChange(file);
    });

    return revoke;
  }

  function initEditModal() {
    const modalEl = $('#editProfileModal');
    const form = $('#editProfileForm');
    const f = form.elements;
    const files = { avatar: null, cover: null };
    let optionsLoaded = false;

    f.bio.addEventListener('input', () => { $('[data-bio-count]').textContent = f.bio.value.length; });
    const revokeAvatar = bindImageInput(
      $('#editAvatarInput'),
      $('[data-edit-avatar]'),
      () => UC.currentUser()?.avatar || '',
      (file) => { files.avatar = file; },
    );
    const revokeCover = bindImageInput(
      $('#editCoverInput'),
      $('[data-edit-cover]'),
      () => UC.currentUser()?.cover || '',
      (file) => { files.cover = file; },
    );

    modalEl.addEventListener('hidden.bs.modal', () => {
      revokeAvatar();
      revokeCover();
    });

    const fillForm = async () => {
      const current = UC.currentUser();
      revokeAvatar();
      revokeCover();
      f.firstName.value = current.firstName || '';
      f.lastName.value = current.lastName || '';
      f.username.value = current.username || '';
      f.university.value = current.university || '';
      f.faculty.value = current.faculty || '';
      f.year.value = current.year || '';
      f.bio.value = current.bio || '';
      f.skills.value = (current.skills || []).join(', ');
      files.avatar = null;
      files.cover = null;
      $('#editAvatarInput').value = '';
      $('#editCoverInput').value = '';
      const avatarPreview = $('[data-edit-avatar]');
      avatarPreview.hidden = !current.avatar;
      if (current.avatar) avatarPreview.src = current.avatar;
      const coverPreview = $('[data-edit-cover]');
      coverPreview.hidden = !current.cover;
      if (current.cover) coverPreview.src = current.cover;
      $('[data-bio-count]').textContent = f.bio.value.length;
      $$('.is-invalid', form).forEach((el) => UC.forms.clearInvalid(el));
      if (!optionsLoaded) {
        try {
          const options = await api.get('meta/options');
          fillDatalist('universityOptions', options.universities);
          fillDatalist('facultyOptions', options.faculties);
          optionsLoaded = true;
        } catch (err) { /* les suggestions sont facultatives */ }
      }
    };

    $$('[data-edit-profile]').forEach((btn) => btn.addEventListener('click', () => {
      fillForm();
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!UC.forms.validateForm(form)) { toast('Veuillez corriger les champs indiqués.', 'danger'); return; }
      const data = new FormData();
      ['firstName', 'lastName', 'username', 'university', 'faculty', 'year', 'bio', 'skills'].forEach((name) => data.append(name, f[name].value.trim()));
      if (files.avatar) data.append('avatar', files.avatar);
      if (files.cover) data.append('cover', files.cover);
      const submit = form.querySelector('[type="submit"]');
      UC.forms.setLoading(submit, true, 'Enregistrement…');
      try {
        const { user: updated } = await api.upload('me/profile', data);
        UC.setCurrentUser(updated);
        bootstrap.Modal.getInstance(modalEl).hide();
        await loadProfile(updated.id);
        renderAll();
        toast('Profil mis à jour.', 'success');
      } catch (err) {
        if (!UC.forms.showServerErrors(form, err)) UC.showError(err);
      } finally {
        UC.forms.setLoading(submit, false);
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Initialisation                                                         */
  /* ---------------------------------------------------------------------- */
  async function init() {
    const me = UC.currentUser();
    const id = Number(params.get('id')) || me.id;
    try {
      await loadProfile(id);
    } catch (err) {
      renderNotFound(err.status === 404 ? '' : err.message);
      return;
    }
    renderAll();
    initTabs();

    const list = $('[data-profile-posts-list]');
    UC.postViews.bindInteractions(list);
    document.addEventListener('uc:posts-changed', (e) => {
      posts = posts.filter((p) => p.id !== e.detail.id);
      profile.stats.posts = Math.max(0, profile.stats.posts - 1);
      paintStats();
      renderPosts();
      renderPhotos();
    });

    const moreBtn = $('[data-profile-more]');
    if (moreBtn) moreBtn.addEventListener('click', loadMorePosts);

    const composerForm = $('#profileComposer');
    if (isOwn() && composerForm) {
      UC.composer.bind(composerForm, {
        onPublished: (post) => {
          posts.unshift(post);
          profile.stats.posts += 1;
          paintStats();
          renderPosts();
          renderPhotos();
          toast('Votre publication est en ligne.', 'success');
        },
      });
    }
    list.addEventListener('click', (e) => {
      if (e.target.closest('[data-focus-composer]') && composerForm) composerForm.querySelector('textarea').focus();
    });

    $('[data-profile-photos]').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-photo-src]');
      if (btn) UC.modals.lightbox(btn.dataset.photoSrc, btn.dataset.photoAlt);
    });

    if (isOwn()) {
      initEditModal();
      UC.onHash('modifier', () => { const btn = $('[data-edit-profile]'); if (btn) btn.click(); });
    } else {
      const followBtn = $('[data-follow-user]');
      followBtn.addEventListener('click', async () => {
        followBtn.disabled = true;
        try {
          const res = await UC.follows.toggle(user().id);
          profile.isFollowing = res.following;
          profile.stats.followers = res.followers;
          paintFollowButton();
          paintStats();
          toast(res.following ? `Vous suivez désormais ${user().fullName}.` : `Vous ne suivez plus ${user().fullName}.`, res.following ? 'success' : 'info');
          if (user().isPrivate) { await loadProfile(user().id); renderPosts(); renderPhotos(); }
        } catch (err) {
          UC.showError(err);
        } finally {
          followBtn.disabled = false;
        }
      });
      $('[data-message-user]').addEventListener('click', () => UC.modals.open('messages', { userId: user().id }));
      const reportBtn = $('[data-report-user]');
      if (reportBtn) {
        reportBtn.addEventListener('click', async () => {
          const reason = await UC.confirm({
            title: `Signaler ${user().fullName}`,
            message: 'Le signalement de ce profil sera transmis à l’équipe de modération.',
            confirmText: 'Signaler',
            danger: true,
            choices: UC.REPORT_REASONS,
            choiceLabel: 'Motif du signalement',
          });
          if (!reason) return;
          try {
            const res = await api.post(`users/${user().id}/report`, { reason });
            toast(res.message || 'Profil signalé.', 'success');
          } catch (err) {
            UC.showError(err);
          }
        });
      }
    }

    UC.onHash('parametres', () => UC.modals.open('settings'));
    UC.onHash('messages', () => UC.modals.open('messages'));
  }

  UC.ready.then(init);
})();
