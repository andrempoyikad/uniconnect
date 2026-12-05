/* ==========================================================================
 * UniConnect — auth.js
 * Inscription (register.html), connexion (login.html), mot de passe oublié
 * et réinitialisation (reset-password.html). Tout passe par l'API Node.js.
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, forms, toast } = UC;

  const field = (form, name) => form.querySelector(`[name="${name}"]`);

  /** Affiche ou masque une alerte contenant un <span> pour le message. */
  function showAlert(el, message, show = true) {
    if (!el) return;
    const span = el.querySelector('span');
    if (span && message) span.textContent = message;
    el.classList.toggle('d-none', !show);
  }

  /** Page de retour après connexion (?next=dashboard.html) — uniquement une page locale du site. */
  function nextPage(fallback) {
    const next = new URLSearchParams(window.location.search).get('next') || '';
    return /^[a-z0-9-]+\.html(?:[?#][^\s]*)?$/i.test(next) ? next : fallback;
  }

  const homeFor = (user) => (UC.isStaff(user) && /admin=1/.test(window.location.search) ? 'admin.html' : 'dashboard.html');

  /* ---------------------------------------------------------------------- */
  /* Inscription                                                             */
  /* ---------------------------------------------------------------------- */
  function initRegister() {
    const form = document.getElementById('registerForm');
    if (!form) return;

    const successBox = document.getElementById('registerSuccess');
    const errorBox = document.querySelector('[data-register-error]');
    const submit = form.querySelector('[data-submit-button]');
    const terms = field(form, 'terms');

    if (UC.site().openRegistration === false) {
      showAlert(errorBox, 'Les inscriptions sont actuellement fermées. Revenez plus tard.');
      Array.from(form.elements).forEach((el) => { el.disabled = true; });
    }

    forms.bindPasswordStrength(field(form, 'password'), form.querySelector('[data-strength-bar]'), form.querySelector('[data-strength-label]'));

    const acceptBtn = document.getElementById('acceptTerms');
    if (acceptBtn) acceptBtn.addEventListener('click', () => { terms.checked = true; forms.clearInvalid(terms); });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showAlert(successBox, '', false);
      showAlert(errorBox, '', false);
      if (!forms.validateForm(form)) {
        toast('Veuillez corriger les champs indiqués.', 'danger');
        return;
      }
      forms.setLoading(submit, true, 'Création du compte…');
      try {
        const res = await api.post('auth/register', {
          fullName: field(form, 'fullName').value.trim(),
          email: field(form, 'email').value.trim(),
          password: field(form, 'password').value,
          confirmPassword: field(form, 'confirmPassword').value,
          terms: terms.checked,
        });
        if (res.status === 'pending') {
          showAlert(successBox, res.message);
          form.reset();
          form.classList.add('d-none');
          return;
        }
        showAlert(successBox, 'Compte créé avec succès ! Redirection vers le fil d’actualité…');
        toast(`Bienvenue sur UniConnect, ${res.user.firstName} !`, 'success');
        setTimeout(() => { window.location.href = 'dashboard.html'; }, 1000);
      } catch (err) {
        if (!forms.showServerErrors(form, err)) showAlert(errorBox, err.message);
      } finally {
        forms.setLoading(submit, false);
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Connexion                                                               */
  /* ---------------------------------------------------------------------- */
  function initLogin() {
    const form = document.getElementById('loginForm');
    if (!form) return;

    const errorBox = form.closest('.auth-card').querySelector('[data-login-error]');
    const submit = form.querySelector('[data-submit-button]');
    const adminMode = new URLSearchParams(window.location.search).get('admin') === '1';

    // Déjà connecté : inutile de rester sur cette page.
    const me = UC.currentUser();
    if (me) { window.location.replace(adminMode && UC.isStaff(me) ? 'admin.html' : nextPage('dashboard.html')); return; }

    if (adminMode) {
      document.title = 'Connexion administrateur — UniConnect';
      document.getElementById('loginTitle').textContent = 'Espace administrateur';
      document.getElementById('loginSubtitle').textContent = 'Connectez-vous avec un compte administrateur ou modérateur.';
      document.getElementById('authVisualTitle').textContent = 'Administration UniConnect';
      document.getElementById('authVisualText').textContent = 'Gérez les inscriptions, les publications et les signalements depuis votre espace.';
      document.querySelector('[data-login-register-link]').classList.add('d-none');
      document.querySelector('[data-login-admin-link]').classList.add('d-none');
      document.querySelector('[data-login-admin-back]').classList.remove('d-none');
      submit.innerHTML = '<i class="bi bi-shield-lock"></i> Accéder à l’administration';
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showAlert(errorBox, '', false);
      if (!forms.validateForm(form)) {
        toast('Veuillez corriger les champs indiqués.', 'danger');
        return;
      }
      forms.setLoading(submit, true, 'Connexion…');
      try {
        const res = await api.post('auth/login', {
          email: field(form, 'email').value.trim(),
          password: field(form, 'password').value,
          remember: field(form, 'remember').checked,
        });
        if (adminMode && !UC.isStaff(res.user)) {
          await api.post('auth/logout');
          showAlert(errorBox, "Ce compte n'a pas accès à l'espace administrateur.");
          return;
        }
        window.location.href = adminMode ? 'admin.html' : nextPage(homeFor(res.user));
      } catch (err) {
        showAlert(errorBox, err.message);
      } finally {
        forms.setLoading(submit, false);
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Mot de passe oublié                                                     */
  /* ---------------------------------------------------------------------- */
  function initForgotPassword() {
    const form = document.getElementById('forgotForm');
    if (!form) return;

    const successBox = document.getElementById('forgotSuccess');
    const errorBox = document.querySelector('[data-forgot-error]');
    const modalEl = document.getElementById('forgotModal');
    const submit = modalEl.querySelector('[data-forgot-submit]');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showAlert(errorBox, '', false);
      if (!forms.validateForm(form)) return;
      forms.setLoading(submit, true, 'Envoi…');
      try {
        const res = await api.post('auth/forgot', { email: field(form, 'email').value.trim() });
        showAlert(successBox, res.message);
        form.classList.add('d-none');
        submit.classList.add('d-none');
      } catch (err) {
        if (!forms.showServerErrors(form, err)) showAlert(errorBox, err.message);
      } finally {
        forms.setLoading(submit, false);
      }
    });

    modalEl.addEventListener('hidden.bs.modal', () => {
      form.reset();
      forms.clearInvalid(field(form, 'email'));
      form.classList.remove('d-none');
      submit.classList.remove('d-none');
      showAlert(successBox, '', false);
      showAlert(errorBox, '', false);
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Réinitialisation du mot de passe (lien reçu par e-mail)                 */
  /* ---------------------------------------------------------------------- */
  function initResetPassword() {
    const form = document.getElementById('resetForm');
    if (!form) return;
    const token = new URLSearchParams(window.location.search).get('token') || '';
    const errorBox = document.querySelector('[data-reset-error]');
    const successBox = document.getElementById('resetSuccess');
    const submit = form.querySelector('[data-submit-button]');

    forms.bindPasswordStrength(field(form, 'password'), form.querySelector('[data-strength-bar]'), form.querySelector('[data-strength-label]'));

    if (!/^[a-f0-9]{64}$/.test(token)) {
      showAlert(errorBox, 'Ce lien de réinitialisation est incomplet. Utilisez le lien reçu par e-mail ou faites une nouvelle demande.');
      Array.from(form.elements).forEach((el) => { el.disabled = true; });
      return;
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showAlert(errorBox, '', false);
      if (!forms.validateForm(form)) return;
      forms.setLoading(submit, true, 'Enregistrement…');
      try {
        const res = await api.post('auth/reset', {
          token,
          password: field(form, 'password').value,
          confirmPassword: field(form, 'confirmPassword').value,
        });
        form.classList.add('d-none');
        showAlert(successBox, res.message);
      } catch (err) {
        if (!forms.showServerErrors(form, err)) showAlert(errorBox, err.message);
      } finally {
        forms.setLoading(submit, false);
      }
    });
  }

  UC.ready.then(() => {
    initRegister();
    initLogin();
    initForgotPassword();
    initResetPassword();
  });
})();
