/*
 * UniConnect — configuration.
 * Copiez ce fichier en config/config.js puis adaptez les valeurs.
 * config/config.js contient des secrets : ne le publiez jamais (il est exclu par .gitignore).
 */
export default {
  app: {
    // URL publique du site, SANS barre oblique finale (sert aux liens envoyés par e-mail).
    // Exemples : 'http://localhost:8000' ou 'https://www.mon-domaine.cd'
    url: process.env.APP_URL || 'http://localhost:8000',
    // Port d'écoute du serveur Node.js
    port: Number(process.env.PORT || 8000),
    // Hôte d'écoute ('127.0.0.1' en local, '0.0.0.0' derrière un reverse proxy)
    host: process.env.HOST || '0.0.0.0',
    // true uniquement en développement : affiche le détail des erreurs serveur dans les réponses.
    debug: process.env.APP_DEBUG === 'true',
    // true si le serveur est derrière un reverse proxy (Nginx, Caddy, Cloudflare...)
    trustProxy: process.env.TRUST_PROXY === 'true',
    timezone: 'Africa/Lubumbashi',
  },

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    name: process.env.DB_NAME || 'uniconnect',
    user: process.env.DB_USER || 'root',
    pass: process.env.DB_PASS ?? '',
  },

  mail: {
    // false : aucun e-mail n'est envoyé (la réinitialisation du mot de passe est alors indisponible).
    enabled: process.env.MAIL_ENABLED !== 'false',
    from: process.env.MAIL_FROM || 'no-reply@uniconnect.test',
    // En local (Laragon : Mailpit écoute sur 127.0.0.1:1025)
    smtpHost: process.env.SMTP_HOST || '127.0.0.1',
    smtpPort: Number(process.env.SMTP_PORT || 1025),
    smtpSecure: process.env.SMTP_SECURE === 'true',
    smtpUser: process.env.SMTP_USER || '',
    smtpPass: process.env.SMTP_PASS || '',
  },

  // Suggestions proposées dans les formulaires (l'utilisateur peut saisir une autre valeur).
  reference: {
    universities: [
      'Université de Kinshasa',
      'Université de Lubumbashi',
      'Université Protestante au Congo',
      'Université Catholique du Congo',
      'Université Pédagogique Nationale',
      'Université de Kisangani',
      'Université de Goma',
      'Institut Supérieur de Commerce',
      'Institut Supérieur Pédagogique',
    ],
    faculties: [
      'Droit',
      'Économie',
      'Génie Civil',
      'Informatique',
      'Lettres Modernes',
      'Marketing',
      'Médecine',
      "Sciences de l'Éducation",
      'Sciences Infirmières',
    ],
  },
};
