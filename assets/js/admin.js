/* ==========================================================================
 * UniConnect — admin.js
 * Tableau de bord administrateur (admin.html) : vue d'ensemble, inscriptions,
 * gestion des rôles et badges vérifiés, modération des publications,
 * signalements, messages de contact, graphiques Chart.js et paramètres.
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, escapeHtml, formatNumber, formatDate, avatarHtml, verifiedIcon, toast } = UC;

  const SECTIONS = {
    dashboard: { title: 'Tableau de bord', hash: 'dashboard' },
    users: { title: 'Utilisateurs', hash: 'utilisateurs', adminOnly: true },
    posts: { title: 'Publications', hash: 'publications' },
    reports: { title: 'Signalements', hash: 'signalements' },
    contact: { title: 'Messages de contact', hash: 'contact', adminOnly: true },
    stats: { title: 'Statistiques', hash: 'statistiques' },
    settings: { title: 'Paramètres', hash: 'parametres', adminOnly: true },
  };
  const STATUS_LABELS = {
    pending: 'En attente',
    validated: 'Validé',
    rejected: 'Rejeté',
    open: 'Ouvert',
    resolved: 'Résolu',
    dismissed: 'Ignoré',
    visible: 'Visible',
    hidden: 'Masquée',
  };
  const ROLE_LABELS = { admin: 'Administrateur', moderator: 'Modérateur', student: 'Étudiant' };
  const statusBadge = (s) => `<span class="status-badge ${escapeHtml(s)}">${escapeHtml(STATUS_LABELS[s] || s)}</span>`;
  const shortDate = (iso) => formatDate(iso, { day: '2-digit', month: 'short', year: 'numeric' });
  const truncate = (text, n) => (text.length > n ? `${text.slice(0, n)}…` : text);

  const data = { overview: null, users: [], posts: [], reports: [], contact: [] };
  const paging = {
    users: { page: 1, limit: 25, total: 0, pendingTotal: 0, q: '', status: 'all' },
    posts: { page: 1, limit: 25, total: 0, hiddenTotal: 0, q: '', status: 'all' },
    reports: { page: 1, limit: 25, total: 0, openTotal: 0, status: 'all' },
    contact: { page: 1, limit: 25, total: 0 },
  };
  let isAdmin = false;

  /* ---------------------------------------------------------------------- */
  /* Pagination générique                                                   */
  /* ---------------------------------------------------------------------- */
  function renderPager(selector, key) {
    const el = document.querySelector(selector);
    if (!el) return;
    const p = paging[key];
    const totalPages = Math.max(1, Math.ceil(p.total / p.limit));
    if (totalPages <= 1) {
      el.innerHTML = '';
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = `
      <span class="fs-sm text-muted-uc">Page ${p.page} sur ${totalPages} (${formatNumber(p.total)} résultats)</span>
      <div class="d-flex gap-2">
        <button type="button" class="btn btn-outline-brand btn-sm" data-page-target="${key}" data-page-dir="-1" ${p.page <= 1 ? 'disabled' : ''}>Précédent</button>
        <button type="button" class="btn btn-outline-brand btn-sm" data-page-target="${key}" data-page-dir="1" ${p.page >= totalPages ? 'disabled' : ''}>Suivant</button>
      </div>`;
  }

  /* ---------------------------------------------------------------------- */
  /* Vue d'ensemble & statistiques                                          */
  /* ---------------------------------------------------------------------- */
  const setText = (selector, value) => document.querySelectorAll(selector).forEach((el) => { el.textContent = value; });

  function renderStats() {
    const s = data.overview.stats;
    setText('[data-stat="totalUsers"]', formatNumber(s.totalUsers));
    setText('[data-stat="validated"]', formatNumber(s.validated));
    setText('[data-stat="pending"]', formatNumber(s.pending));
    setText('[data-stat="reports"]', formatNumber(s.openReports));
    document.querySelector('[data-stat="validatedRate"]').innerHTML = `<i class="bi bi-patch-check"></i> ${String(s.validatedRate).replace('.', ',')} % des comptes`;
    document.querySelector('[data-stat="usersTrend"]').innerHTML = s.usersTrend === null
      ? `<i class="bi bi-person-plus"></i> +${formatNumber(s.newThisMonth)} ce mois`
      : `<i class="bi ${s.usersTrend >= 0 ? 'bi-arrow-up-right' : 'bi-arrow-down-right'}"></i> ${s.usersTrend >= 0 ? '+' : ''}${String(s.usersTrend).replace('.', ',')} % ce mois`;
    setText('[data-stat="activity"]', `${s.activityRate} %`);
    setText('[data-kpi="newThisMonth"]', `+${formatNumber(s.newThisMonth)}`);
    setText('[data-kpi="postsThisMonth"]', formatNumber(s.postsThisMonth));
    setText('[data-kpi="resolvedRate"]', `${s.resolvedRate} %`);
    setText('[data-kpi="activity"]', `${s.activityRate} %`);

    const pendingBadge = document.querySelector('[data-badge-pending]');
    pendingBadge.textContent = s.pending;
    pendingBadge.hidden = s.pending === 0 || !isAdmin;
    const reportsBadge = document.querySelector('[data-badge-reports]');
    reportsBadge.textContent = s.openReports;
    reportsBadge.hidden = s.openReports === 0;
  }

  function userActions(u) {
    if (!isAdmin || u.role === 'admin') return '';
    const name = escapeHtml(u.fullName);
    const nextRole = u.role === 'moderator' ? 'student' : 'moderator';
    const roleTitle = u.role === 'moderator' ? 'Passer en étudiant' : 'Promouvoir modérateur';
    const verifyTitle = u.verified ? 'Retirer le badge vérifié' : 'Certifier le profil';
    return `${u.status !== 'validated' ? `<button type="button" class="icon-btn success" data-validate="${u.id}" title="Valider" aria-label="Valider le compte de ${name}"><i class="bi bi-check-lg"></i></button>` : ''}`
      + `${u.status !== 'rejected' ? `<button type="button" class="icon-btn danger" data-reject="${u.id}" data-name="${name}" title="Rejeter" aria-label="Rejeter le compte de ${name}"><i class="bi bi-x-lg"></i></button>` : ''}`
      + `${u.status === 'validated' ? `<button type="button" class="icon-btn ${u.verified ? 'active' : ''}" data-verify-user="${u.id}" title="${verifyTitle}" aria-label="${verifyTitle} (${name})"><i class="bi bi-patch-check${u.verified ? '-fill' : ''}"></i></button>` : ''}`
      + `${u.id !== UC.currentUser().id ? `<button type="button" class="icon-btn" data-role-user="${u.id}" data-next-role="${nextRole}" data-name="${name}" title="${roleTitle}" aria-label="${roleTitle} (${name})"><i class="bi bi-shield${u.role === 'moderator' ? '-fill text-brand' : ''}"></i></button>` : ''}`;
  }

  function renderRecentRegistrations() {
    const tbody = document.querySelector('[data-recent-registrations]');
    const list = data.overview.recentUsers;
    tbody.innerHTML = list.length ? list.map((u) => `<tr>
        <td><div class="table-user">${avatarHtml(u, 'md')}<div><strong>${escapeHtml(u.fullName)} ${verifiedIcon(u)}</strong><small>${escapeHtml(u.email || '')}</small></div></div></td>
        <td class="text-nowrap">${shortDate(u.createdAt)}</td>
        <td>${statusBadge(u.status)}</td>
        <td class="text-end"><div class="table-actions">${userActions(u)}</div></td>
      </tr>`).join('') : '<tr><td colspan="4" class="table-empty">Aucune inscription pour le moment.</td></tr>';
  }

  function postActions(p) {
    const hidden = p.status === 'hidden';
    return `<button type="button" class="icon-btn" data-toggle-post="${p.id}" data-hidden="${hidden}" title="${hidden ? 'Réafficher' : 'Masquer'}" aria-label="${hidden ? 'Réafficher' : 'Masquer'} la publication"><i class="bi ${hidden ? 'bi-eye' : 'bi-eye-slash'}"></i></button>
      <button type="button" class="icon-btn danger" data-delete-post="${p.id}" title="Supprimer" aria-label="Supprimer la publication"><i class="bi bi-trash3"></i></button>`;
  }

  function renderRecentPosts() {
    const box = document.querySelector('[data-recent-posts]');
    const list = data.overview.recentPosts;
    box.innerHTML = list.length ? list.map((p) => `<div class="moderation-item">
        ${avatarHtml(p.author, 'md')}
        <div class="moderation-body">
          <strong>${escapeHtml(p.author ? p.author.fullName : 'Étudiant')}</strong> <span class="text-muted-uc fs-sm">· ${UC.timeAgo(p.createdAt)}</span>
          <p class="moderation-text">${escapeHtml(truncate(p.text || '(image)', 120))}</p>
          <div class="moderation-meta"><span><i class="bi bi-hand-thumbs-up"></i> ${p.likes}</span><span><i class="bi bi-chat-square-text"></i> ${p.comments}</span>${p.status === 'hidden' ? statusBadge('hidden') : ''}</div>
        </div>
        <div class="moderation-actions">${postActions(p)}</div>
      </div>`).join('') : '<p class="table-empty">Aucune publication.</p>';
  }

  async function loadOverview() {
    data.overview = await api.get('admin/overview');
    renderStats();
    renderRecentRegistrations();
    renderRecentPosts();
  }

  /* ---------------------------------------------------------------------- */
  /* Utilisateurs                                                           */
  /* ---------------------------------------------------------------------- */
  function renderUsers() {
    const tbody = document.querySelector('[data-users-table]');
    const rows = data.users;
    tbody.innerHTML = rows.length ? rows.map((u) => `<tr>
        <td><div class="table-user">${avatarHtml(u, 'md')}<div><strong>${escapeHtml(u.fullName)} ${verifiedIcon(u)}</strong><small>${escapeHtml(u.email)} · ${escapeHtml(ROLE_LABELS[u.role] || u.role)}</small></div></div></td>
        <td>${escapeHtml(u.university || '—')}</td>
        <td class="text-nowrap">${shortDate(u.createdAt)}</td>
        <td>${statusBadge(u.status)}</td>
        <td class="text-end"><div class="table-actions">
          ${userActions(u)}
          <a class="icon-btn" href="profile.html?id=${u.id}" title="Voir le profil" aria-label="Voir le profil de ${escapeHtml(u.fullName)}"><i class="bi bi-eye"></i></a>
        </div></td>
      </tr>`).join('') : '<tr><td colspan="5" class="table-empty">Aucun utilisateur ne correspond à votre recherche.</td></tr>';
    document.querySelector('[data-users-summary]').textContent = `${UC.plural(paging.users.total, 'compte')} · ${paging.users.pendingTotal} en attente de validation`;
    renderPager('[data-users-pagination]', 'users');
  }

  async function loadUsers() {
    if (!isAdmin) return;
    const p = paging.users;
    const qs = new URLSearchParams({ page: String(p.page), limit: String(p.limit) });
    if (p.q.trim()) qs.set('q', p.q.trim());
    if (p.status !== 'all') qs.set('status', p.status);
    const res = await api.get(`admin/users?${qs.toString()}`);
    data.users = res.users;
    p.total = res.total;
    p.pendingTotal = res.pendingTotal;
    renderUsers();
  }

  async function validateUser(id) {
    const { user } = await api.post(`admin/users/${id}/validate`);
    toast(`Compte de ${user.fullName} validé.`, 'success');
    await refreshAll();
  }

  async function rejectUser(id, name) {
    const ok = await UC.confirm({ title: 'Rejeter cette inscription ?', message: `${name} ne pourra plus se connecter. Vous pourrez valider ce compte plus tard si besoin.`, confirmText: 'Rejeter', danger: true });
    if (!ok) return;
    await api.post(`admin/users/${id}/reject`);
    toast('Inscription rejetée.', 'info');
    await refreshAll();
  }

  async function toggleVerifyUser(id) {
    const { user } = await api.post(`admin/users/${id}/verify`);
    toast(user.verified ? `${user.fullName} est maintenant certifié.` : `Badge vérifié retiré pour ${user.fullName}.`, 'info');
    await refreshAll();
  }

  async function toggleUserRole(id, nextRole, name) {
    const label = nextRole === 'moderator' ? 'Modérateur' : 'Étudiant';
    const ok = await UC.confirm({
      title: `Changer le rôle de ${name} ?`,
      message: `Ce compte passera au rôle « ${label} ».`,
      confirmText: 'Confirmer',
    });
    if (!ok) return;
    await api.post(`admin/users/${id}/role`, { role: nextRole });
    toast(`Rôle mis à jour (${label}).`, 'success');
    await refreshAll();
  }

  /* ---------------------------------------------------------------------- */
  /* Publications                                                           */
  /* ---------------------------------------------------------------------- */
  function renderPostsTable() {
    const tbody = document.querySelector('[data-posts-table]');
    tbody.innerHTML = data.posts.length ? data.posts.map((p) => `<tr>
        <td style="min-width: 260px"><div class="moderation-text" style="-webkit-line-clamp: 2">${escapeHtml(truncate(p.text || '(image seule)', 140))}</div>${p.image ? `<a class="fs-sm" href="${escapeHtml(p.image)}" target="_blank" rel="noopener"><i class="bi bi-image"></i> Voir l’image</a>` : ''}</td>
        <td><div class="table-user">${avatarHtml(p.author, 'sm')}<div><strong>${escapeHtml(p.author ? p.author.fullName : '—')}</strong></div></div></td>
        <td class="text-nowrap">${shortDate(p.createdAt)}</td>
        <td class="text-nowrap"><i class="bi bi-hand-thumbs-up"></i> ${p.likes} · <i class="bi bi-chat-square-text"></i> ${p.comments}</td>
        <td>${statusBadge(p.status)}</td>
        <td class="text-end"><div class="table-actions">${postActions(p)}</div></td>
      </tr>`).join('') : '<tr><td colspan="6" class="table-empty">Aucune publication à afficher.</td></tr>';
    document.querySelector('[data-posts-summary]').textContent = `${UC.plural(paging.posts.total, 'publication')} · ${paging.posts.hiddenTotal} masquée(s)`;
    renderPager('[data-posts-pagination]', 'posts');
  }

  async function loadPosts() {
    const p = paging.posts;
    const qs = new URLSearchParams({ page: String(p.page), limit: String(p.limit) });
    if (p.q.trim()) qs.set('q', p.q.trim());
    if (p.status !== 'all') qs.set('status', p.status);
    const res = await api.get(`admin/posts?${qs.toString()}`);
    data.posts = res.posts;
    p.total = res.total;
    p.hiddenTotal = res.hiddenTotal;
    renderPostsTable();
  }

  async function togglePost(id, hidden) {
    await api.post(`admin/posts/${id}/${hidden ? 'show' : 'hide'}`);
    toast(hidden ? 'Publication réaffichée.' : 'Publication masquée pour tous les étudiants.', 'info');
    await refreshAll();
  }

  async function deletePost(id) {
    const ok = await UC.confirm({ title: 'Supprimer cette publication ?', message: 'Elle sera définitivement supprimée, avec ses commentaires et ses J’aime.', confirmText: 'Supprimer', danger: true });
    if (!ok) return;
    await api.del(`admin/posts/${id}`);
    toast('Publication supprimée.', 'success');
    await refreshAll();
  }

  /* ---------------------------------------------------------------------- */
  /* Signalements                                                           */
  /* ---------------------------------------------------------------------- */
  function renderReports() {
    const tbody = document.querySelector('[data-reports-table]');
    tbody.innerHTML = data.reports.length ? data.reports.map((r) => {
      let target = 'Publication supprimée';
      if (r.postId) {
        const hiddenNote = r.postStatus === 'hidden' ? ' <span class="badge-soft">masquée</span>' : '';
        target = `Publication de <strong>${escapeHtml(r.postAuthor ? r.postAuthor.fullName : '—')}</strong>${hiddenNote}<div class="moderation-text mt-1" style="max-width: 420px">« ${escapeHtml(truncate(r.postText || '', 200))} »</div>`;
      } else if (r.reportedUser) {
        target = `Profil de <a href="profile.html?id=${r.reportedUser.id}"><strong>${escapeHtml(r.reportedUser.fullName)}</strong></a>`;
      }
      const open = r.status === 'open';
      return `<tr>
        <td><div class="table-user">${avatarHtml(r.reporter, 'sm')}<div><strong>${escapeHtml(r.reporter ? r.reporter.fullName : 'Utilisateur supprimé')}</strong></div></div></td>
        <td>${target}<div class="fs-sm text-muted-uc mt-1"><i class="bi bi-flag"></i> Motif : ${escapeHtml(r.reason)}</div></td>
        <td class="text-nowrap">${shortDate(r.createdAt)}</td>
        <td>${statusBadge(r.status)}</td>
        <td class="text-end"><div class="table-actions">
          ${open
            ? `${r.postId && r.postStatus !== 'hidden' ? `<button type="button" class="icon-btn" data-toggle-post="${r.postId}" data-hidden="false" title="Masquer la publication" aria-label="Masquer la publication signalée"><i class="bi bi-eye-slash"></i></button>` : ''}
               <button type="button" class="icon-btn success" data-report-action="resolve" data-report="${r.id}" title="Résoudre" aria-label="Marquer le signalement comme résolu"><i class="bi bi-check-lg"></i></button>
               <button type="button" class="icon-btn" data-report-action="dismiss" data-report="${r.id}" title="Ignorer" aria-label="Ignorer le signalement"><i class="bi bi-slash-circle"></i></button>`
            : `<button type="button" class="icon-btn" data-report-action="reopen" data-report="${r.id}" title="Rouvrir" aria-label="Rouvrir le signalement"><i class="bi bi-arrow-counterclockwise"></i></button>`}
        </div></td>
      </tr>`;
    }).join('') : '<tr><td colspan="5" class="table-empty">Aucun signalement. Tout est calme 🎉</td></tr>';
    document.querySelector('[data-reports-summary]').textContent = `${paging.reports.openTotal} ouvert(s) sur ${paging.reports.total}`;
    renderPager('[data-reports-pagination]', 'reports');
  }

  async function loadReports() {
    const p = paging.reports;
    const qs = new URLSearchParams({ page: String(p.page), limit: String(p.limit) });
    if (p.status !== 'all') qs.set('status', p.status);
    const res = await api.get(`admin/reports?${qs.toString()}`);
    data.reports = res.reports;
    p.total = res.total;
    p.openTotal = res.openTotal;
    renderReports();
  }

  async function setReport(id, action) {
    await api.post(`admin/reports/${id}/${action}`);
    toast({ resolve: 'Signalement résolu.', dismiss: 'Signalement ignoré.', reopen: 'Signalement rouvert.' }[action], action === 'resolve' ? 'success' : 'info');
    await refreshAll();
  }

  /* ---------------------------------------------------------------------- */
  /* Messages de contact                                                    */
  /* ---------------------------------------------------------------------- */
  function renderContact() {
    const box = document.querySelector('[data-contact-list]');
    box.innerHTML = data.contact.length ? data.contact.map((m) => `
      <div class="moderation-item">
        <span class="avatar avatar-md avatar-fallback" aria-hidden="true">${escapeHtml(UC.initials(m.name))}</span>
        <div class="moderation-body">
          <strong>${escapeHtml(m.name)}</strong> <a class="fs-sm" href="mailto:${escapeHtml(m.email)}">${escapeHtml(m.email)}</a>
          <span class="text-muted-uc fs-sm">· ${UC.timeAgo(m.createdAt)}</span>
          <div class="fs-sm fw-semibold mt-1">${escapeHtml(m.subject)}</div>
          <p class="moderation-text" style="-webkit-line-clamp: unset; white-space: pre-line">${escapeHtml(m.message)}</p>
        </div>
        <div class="moderation-actions"><button type="button" class="icon-btn danger" data-delete-contact="${m.id}" title="Supprimer" aria-label="Supprimer le message"><i class="bi bi-trash3"></i></button></div>
      </div>`).join('') : '<p class="table-empty">Aucun message reçu.</p>';
    document.querySelector('[data-contact-summary]').textContent = UC.plural(paging.contact.total, 'message');
    renderPager('[data-contact-pagination]', 'contact');
  }

  async function loadContact() {
    if (!isAdmin) return;
    const p = paging.contact;
    const res = await api.get(`admin/contact?page=${p.page}&limit=${p.limit}`);
    data.contact = res.messages;
    p.total = res.total;
    renderContact();
  }

  async function deleteContact(id) {
    const ok = await UC.confirm({ title: 'Supprimer ce message ?', message: 'Le message sera définitivement supprimé.', confirmText: 'Supprimer', danger: true });
    if (!ok) return;
    await api.del(`admin/contact/${id}`);
    if (data.contact.length === 1 && paging.contact.page > 1) {
      paging.contact.page -= 1;
    }
    await loadContact();
  }

  /* ---------------------------------------------------------------------- */
  /* Graphiques (Chart.js)                                                  */
  /* ---------------------------------------------------------------------- */
  const charts = {};
  let period = 12;

  function chartFallback(canvas, message) {
    const div = document.createElement('div');
    div.className = 'chart-fallback';
    div.textContent = message;
    canvas.replaceWith(div);
  }

  function lineChart(canvasId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !data.overview) return;
    if (!window.Chart) { chartFallback(canvas, 'Graphique indisponible (Chart.js non chargé).'); return; }
    Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
    Chart.defaults.color = '#77778D';
    Chart.defaults.borderColor = '#F1F0F7';
    const g = data.overview.growth;
    const months = canvasId === 'usersChart' ? period : 12;
    const chartData = {
      labels: g.labels.slice(-months),
      datasets: [{
        label: 'Comptes inscrits',
        data: g.users.slice(-months),
        borderColor: '#5B35D5',
        backgroundColor: (ctx) => {
          const { chart } = ctx;
          const { ctx: c, chartArea } = chart;
          if (!chartArea) return 'rgba(91,53,213,.12)';
          const gradient = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          gradient.addColorStop(0, 'rgba(91,53,213,.28)');
          gradient.addColorStop(1, 'rgba(91,53,213,0)');
          return gradient;
        },
        fill: true, tension: 0.4, borderWidth: 2.5,
        pointRadius: 3, pointBackgroundColor: '#5B35D5', pointBorderColor: '#fff', pointBorderWidth: 2,
      }],
    };
    if (charts[canvasId]) { charts[canvasId].data = chartData; charts[canvasId].update(); return; }
    charts[canvasId] = new Chart(canvas, {
      type: 'line',
      data: chartData,
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { backgroundColor: '#171B3A', padding: 10, cornerRadius: 8, callbacks: { label: (c) => ` ${formatNumber(c.parsed.y)} comptes` } } },
        scales: { y: { beginAtZero: true, grid: { color: '#F1F0F7' }, ticks: { precision: 0, callback: (v) => formatNumber(v) } }, x: { grid: { display: false } } },
      },
    });
  }

  function barChart(canvasId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !data.overview) return;
    if (!window.Chart) { chartFallback(canvas, 'Graphique indisponible (Chart.js non chargé).'); return; }
    const g = data.overview.growth;
    const chartData = { labels: g.labels, datasets: [{ label: 'Publications', data: g.posts, backgroundColor: '#7955E8', hoverBackgroundColor: '#5B35D5', borderRadius: 6, maxBarThickness: 28 }] };
    if (charts[canvasId]) { charts[canvasId].data = chartData; charts[canvasId].update(); return; }
    charts[canvasId] = new Chart(canvas, {
      type: 'bar',
      data: chartData,
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { backgroundColor: '#171B3A', padding: 10, cornerRadius: 8, callbacks: { label: (c) => ` ${formatNumber(c.parsed.y)} publications` } } },
        scales: { y: { beginAtZero: true, grid: { color: '#F1F0F7' }, ticks: { precision: 0 } }, x: { grid: { display: false } } },
      },
    });
  }

  function refreshCharts() {
    Object.keys(charts).forEach((id) => (id === 'postsChart' ? barChart(id) : lineChart(id)));
  }

  /* ---------------------------------------------------------------------- */
  /* Paramètres                                                             */
  /* ---------------------------------------------------------------------- */
  async function initSettings() {
    const form = document.getElementById('adminSettingsForm');
    if (!form || !isAdmin) return;
    const apply = (values) => {
      Array.from(form.elements).forEach((el) => {
        if (!el.name || !(el.name in values)) return;
        if (el.type === 'checkbox') el.checked = !!values[el.name]; else el.value = values[el.name];
      });
    };
    const collect = () => {
      const values = {};
      Array.from(form.elements).forEach((el) => { if (el.name) values[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
      values.maxImageSize = Number(values.maxImageSize);
      return values;
    };
    const { settings, defaults } = await api.get('admin/settings');
    apply(settings);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!UC.forms.validateForm(form)) { toast('Veuillez corriger les champs indiqués.', 'danger'); return; }
      const submit = form.querySelector('[type="submit"]');
      UC.forms.setLoading(submit, true, 'Enregistrement…');
      try {
        apply((await api.put('admin/settings', collect())).settings);
        toast('Paramètres de la plateforme enregistrés.', 'success');
      } catch (err) {
        if (!UC.forms.showServerErrors(form, err)) UC.showError(err);
      } finally {
        UC.forms.setLoading(submit, false);
      }
    });
    form.addEventListener('reset', async (e) => {
      e.preventDefault();
      const ok = await UC.confirm({ title: 'Rétablir les paramètres par défaut ?', message: 'Les valeurs par défaut seront enregistrées immédiatement.', confirmText: 'Rétablir' });
      if (!ok) return;
      try {
        apply((await api.put('admin/settings', defaults)).settings);
        toast('Paramètres par défaut rétablis.', 'info');
      } catch (err) { UC.showError(err); }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Navigation entre sections                                              */
  /* ---------------------------------------------------------------------- */
  function showSection(name, updateHash = true) {
    let section = SECTIONS[name] ? name : 'dashboard';
    if (SECTIONS[section].adminOnly && !isAdmin) section = 'dashboard';
    document.querySelectorAll('[data-admin-section]').forEach((a) => {
      const on = a.dataset.adminSection === section;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-admin-panel]').forEach((p) => { p.hidden = p.dataset.adminPanel !== section; });
    document.querySelector('[data-admin-title]').textContent = SECTIONS[section].title;
    if (updateHash && window.location.hash !== `#${SECTIONS[section].hash}`) history.replaceState(null, '', `#${SECTIONS[section].hash}`);
    if (section === 'dashboard') lineChart('usersChart');
    if (section === 'stats') { lineChart('usersGrowthChart'); barChart('postsChart'); }
    UC.closeSidebars();
    window.scrollTo({ top: 0 });
  }

  const sectionForHash = (hash) => Object.keys(SECTIONS).find((k) => SECTIONS[k].hash === hash) || 'dashboard';

  /* ---------------------------------------------------------------------- */
  /* Rafraîchissement global & événements                                   */
  /* ---------------------------------------------------------------------- */
  async function refreshAll() {
    await Promise.all([loadOverview(), loadUsers(), loadPosts(), loadReports()]);
    refreshCharts();
  }

  const run = (fn) => Promise.resolve().then(fn).catch(UC.showError);

  function debounce(fn, delay = 200) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); };
  }

  async function init() {
    if (!document.querySelector('[data-admin-panel]')) return;
    isAdmin = UC.currentUser().role === 'admin';
    document.querySelectorAll('[data-admin-only]').forEach((el) => { el.hidden = !isAdmin; });

    document.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-admin-section], [data-admin-goto]');
      if (nav) { e.preventDefault(); showSection(nav.dataset.adminSection || nav.dataset.adminGoto); return; }
      const validate = e.target.closest('[data-validate]');
      if (validate) { run(() => validateUser(validate.dataset.validate)); return; }
      const reject = e.target.closest('[data-reject]');
      if (reject) { run(() => rejectUser(reject.dataset.reject, reject.dataset.name)); return; }
      const verify = e.target.closest('[data-verify-user]');
      if (verify) { run(() => toggleVerifyUser(verify.dataset.verifyUser)); return; }
      const role = e.target.closest('[data-role-user]');
      if (role) { run(() => toggleUserRole(role.dataset.roleUser, role.dataset.nextRole, role.dataset.name)); return; }
      const toggle = e.target.closest('[data-toggle-post]');
      if (toggle) { run(() => togglePost(toggle.dataset.togglePost, toggle.dataset.hidden === 'true')); return; }
      const del = e.target.closest('[data-delete-post]');
      if (del) { run(() => deletePost(del.dataset.deletePost)); return; }
      const report = e.target.closest('[data-report-action]');
      if (report) { run(() => setReport(report.dataset.report, report.dataset.reportAction)); return; }
      const contact = e.target.closest('[data-delete-contact]');
      if (contact) { run(() => deleteContact(contact.dataset.deleteContact)); return; }
      const pager = e.target.closest('[data-page-target]');
      if (pager) {
        const key = pager.dataset.pageTarget;
        const dir = Number(pager.dataset.pageDir);
        paging[key].page = Math.max(1, paging[key].page + dir);
        const loaders = { users: loadUsers, posts: loadPosts, reports: loadReports, contact: loadContact };
        run(loaders[key]);
      }
    });

    const usersSearch = document.getElementById('usersSearch');
    if (usersSearch) {
      usersSearch.addEventListener('input', debounce(() => { paging.users.q = usersSearch.value; paging.users.page = 1; run(loadUsers); }));
    }
    const usersStatus = document.getElementById('usersStatusFilter');
    if (usersStatus) {
      usersStatus.addEventListener('change', () => { paging.users.status = usersStatus.value; paging.users.page = 1; run(loadUsers); });
    }
    const postsSearch = document.getElementById('postsSearch');
    if (postsSearch) {
      postsSearch.addEventListener('input', debounce(() => { paging.posts.q = postsSearch.value; paging.posts.page = 1; run(loadPosts); }));
    }
    const postsStatus = document.getElementById('postsStatusFilter');
    if (postsStatus) {
      postsStatus.addEventListener('change', () => { paging.posts.status = postsStatus.value; paging.posts.page = 1; run(loadPosts); });
    }
    const reportsStatus = document.getElementById('reportsStatusFilter');
    if (reportsStatus) {
      reportsStatus.addEventListener('change', () => { paging.reports.status = reportsStatus.value; paging.reports.page = 1; run(loadReports); });
    }

    document.getElementById('chartPeriod').addEventListener('change', (e) => { period = Number(e.target.value); lineChart('usersChart'); });
    window.addEventListener('hashchange', () => showSection(sectionForHash(window.location.hash.slice(1)), false));

    try {
      await Promise.all([refreshAll(), loadContact(), initSettings()]);
    } catch (err) {
      UC.showError(err);
    }
    showSection(sectionForHash(window.location.hash.slice(1)), false);
  }

  UC.ready.then(init);
})();
