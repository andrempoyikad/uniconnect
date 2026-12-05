/* ==========================================================================
 * UniConnect — home.js
 * Page d'accueil publique (index.html) :
 *   - chiffres réels de la communauté
 *   - formulaire de contact (enregistré en base, transmis par e-mail si configuré)
 *   - lien actif de la navigation selon la section visible
 *   - fermeture du menu mobile après un clic
 * ========================================================================== */
(function () {
  'use strict';

  const UC = window.UC;
  const { api, forms, toast } = UC;

  async function loadStats() {
    const slots = document.querySelectorAll('[data-community]');
    if (!slots.length) return;
    try {
      const stats = await api.get('stats');
      slots.forEach((el) => { el.textContent = UC.formatNumber(stats[el.dataset.community]); });
    } catch (err) { /* chiffres non essentiels */ }
  }

  function initContactForm() {
    const form = document.getElementById('contactForm');
    if (!form) return;
    const button = form.querySelector('button[type="submit"]');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!forms.validateForm(form)) return;
      forms.setLoading(button, true, 'Envoi en cours…');
      try {
        const res = await api.post('contact', {
          name: form.elements.name.value.trim(),
          email: form.elements.email.value.trim(),
          subject: form.elements.subject.value,
          message: form.elements.message.value.trim(),
        });
        form.reset();
        toast(res.message, 'success');
      } catch (err) {
        if (!forms.showServerErrors(form, err)) UC.showError(err);
      } finally {
        forms.setLoading(button, false);
      }
    });
  }

  /** Met en surbrillance le lien de la section actuellement visible. */
  function initScrollSpy() {
    const links = Array.from(document.querySelectorAll('.navbar-public-links a'));
    const sections = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
    if (!sections.length || !('IntersectionObserver' in window)) return;

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        links.forEach((a) => {
          const active = a.getAttribute('href') === `#${entry.target.id}`;
          a.classList.toggle('active', active);
          if (active) a.setAttribute('aria-current', 'page');
          else a.removeAttribute('aria-current');
        });
      });
    }, { rootMargin: '-35% 0px -55% 0px' });

    sections.forEach((s) => observer.observe(s));
  }

  /** Referme le menu mobile (collapse Bootstrap) après un clic sur un lien. */
  function initMobileMenu() {
    const nav = document.getElementById('publicNav');
    if (!nav) return;
    nav.addEventListener('click', (e) => {
      if (e.target.closest('a') && nav.classList.contains('show')) {
        bootstrap.Collapse.getOrCreateInstance(nav, { toggle: false }).hide();
      }
    });
  }

  UC.ready.then(() => {
    loadStats();
    initContactForm();
    initScrollSpy();
    initMobileMenu();
  });
})();
