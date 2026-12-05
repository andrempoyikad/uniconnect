<<<<<<< HEAD
# UniConnect

> **Les étudiants connectés, les idées partagées.**
> Réseau social universitaire : HTML5 · CSS3 · JavaScript vanilla · Bootstrap 5 côté client, **Node.js (Express) + MySQL 8** côté serveur.

Le site ne contient aucune donnée de démonstration : tout ce qui s'affiche (étudiants, publications, statistiques, coordonnées de contact) provient de la base de données ou des paramètres saisis dans l'espace administrateur.

---

## 1. Prérequis

- **Node.js 20+** (testé avec Node.js 26) et **npm**
- **MySQL 8** ou **MariaDB 10.6+** (ex. Laragon sous Windows)

## 2. Installation

1. Installez les dépendances Node.js :

   ```powershell
   npm install
   ```

2. Copiez la configuration et adaptez-la si besoin (identifiants MySQL, port, URL du site) :

   ```powershell
   Copy-Item config\config.example.js config\config.js
   ```

   Les variables d'environnement (`PORT`, `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS`, `SMTP_HOST`, `SMTP_PORT`, etc.) peuvent aussi surcharger `config/config.js`.

3. Démarrez MySQL (par exemple depuis Laragon), puis créez la base, les tables et le premier compte administrateur :

   ```powershell
   npm run install-db
   ```

   Version non interactive :

   ```powershell
   node database/install.js --admin-email=vous@domaine.cd --admin-password="MotDePasse2026" --admin-first-name=Prénom --admin-last-name=Nom
   ```

   Le script est idempotent : il crée ou met à jour les tables sans perdre les données existantes et ne crée pas de second administrateur.

4. Démarrez le serveur Node.js :

   ```powershell
   npm start
   ```

   (En développement avec rechargement automatique : `npm run dev`.)

5. Ouvrez **http://localhost:8000**, connectez-vous avec le compte administrateur (`login.html?admin=1`), puis allez dans **Espace administrateur → Paramètres** pour renseigner le nom du site, l'e-mail, le téléphone, l'adresse et les horaires affichés sur la page d'accueil.

### E-mails

Les e-mails (réinitialisation du mot de passe, notifications, transfert du formulaire de contact) sont envoyés via **Nodemailer** selon les réglages `mail` de `config/config.js` (`smtpHost`, `smtpPort`, `smtpUser`, `smtpPass`, `smtpSecure`). En local avec Laragon, **Mailpit** écoute sur `127.0.0.1:1025` (interface sur http://localhost:8025).

## 3. Pages

| Fichier | Rôle |
|---|---|
| `index.html` | Accueil public : présentation, chiffres réels de la communauté, formulaire de contact |
| `register.html` | Inscription |
| `login.html` | Connexion, « se souvenir de moi », mot de passe oublié |
| `reset-password.html` | Choix d'un nouveau mot de passe (lien reçu par e-mail, valable 1 heure) |
| `dashboard.html` | Fil d'actualité paginé : publications (texte + image), J'aime, commentaires, partages, tendances |
| `profile.html` | Profil (`?id=12` pour un autre étudiant, `#modifier` pour l'édition, signalement de profil) |
| `discover.html` | Annuaire paginé avec recherche et filtres côté serveur (`#abonnements` pour vos abonnements) |
| `admin.html` | Administration : statistiques, comptes (validation, certification, rôles), publications, signalements, contact, paramètres |

Les pages connectées redirigent vers `login.html` si la session n'est pas ouverte. `admin.html` est réservée aux rôles **admin** et **moderator** ; un modérateur n'accède qu'à la vue d'ensemble, aux publications, aux signalements et aux statistiques.

## 4. Organisation du code

```
server.js              Point d'entrée HTTP Express (pages HTML, /assets, /uploads, /api)
routes/                auth, posts, users, social (notifications, messages, contact), admin
src/                   Configuration, pool MySQL, outils HTTP, auth/sessions/CSRF, uploads, e-mails, paramètres, présentation JSON
config/                config.example.js (modèle) → config.js (local, non versionné)
database/              schema.sql + install.js
uploads/               Images envoyées par les utilisateurs (posts, avatars, couvertures)
tests/                 Tests unitaires et API (node --test)
assets/js/main.js      Couche API, session, composants communs (publications, notifications, messages…)
assets/js/*.js         Un script par page
```

### Principales routes de l'API (`/api/...`)

| Méthode et route | Rôle |
|---|---|
| `GET /api/auth/me` | Session courante, jeton CSRF, paramètres publics du site |
| `POST /api/auth/register`, `auth/login`, `auth/logout` | Inscription, connexion, déconnexion |
| `POST /api/auth/forgot`, `auth/reset`, `auth/password` | Mot de passe oublié, réinitialisation, changement |
| `GET /api/feed`, `GET /api/posts/:id`, `POST /api/posts`, `DELETE /api/posts/:id` | Fil paginé, consultation unitaire, publication (multipart), suppression |
| `POST /api/posts/:id/like · share · comments · hide · report` | Interactions (partage unique par utilisateur) |
| `GET /api/users`, `users/:id`, `users/:id/posts`, `POST /api/users/:id/follow · report` | Annuaire paginé, profils, abonnements, signalement de profil |
| `POST /api/me/profile`, `PUT /api/me/settings` | Édition du profil, préférences |
| `GET /api/notifications`, `GET/POST /api/messages/:id` | Notifications, messagerie (filtrage des mots interdits inclus) |
| `POST /api/contact` | Formulaire de contact public |
| `GET /api/stats`, `GET /api/trends` | Chiffres publics, hashtags tendance |
| `/api/admin/...` | Vue d'ensemble, comptes (validation, certification, rôles), publications, signalements, contact, paramètres |

## 5. Sécurité

- Mots de passe hachés avec `bcryptjs` (8 caractères minimum, max 72 octets UTF-8, au moins une lettre et un chiffre), compatible avec les empreintes bcrypt existantes (`$2y$` / `$2b$`).
- Sessions persistées en base MySQL (`sessions`), cookie `HttpOnly` / `SameSite=Lax`, jeton CSRF (`X-CSRF-Token`) vérifié à temps constant sur toute mutation.
- Jeton « Se souvenir de moi » rotatif avec fenêtre de grâce concurrente de 15 s et révocation globale en cas de rejeu hors fenêtre.
- Limitation des tentatives de connexion (10 par e-mail et 30 par IP sur 15 minutes) et du formulaire de contact (5 par heure et par IP).
- Requêtes SQL paramétrées (`mysql2`) ; échappement systématique côté client.
- Images validées par octets magiques et dimensions réelles (JPG, PNG, WebP, GIF) avant écriture sur disque avec nom aléatoire ; `/uploads` servi avec `Content-Security-Policy: default-src 'none'; img-src 'self'` et `X-Content-Type-Options: nosniff`.
- Seules les pages HTML publiques, `/assets` et `/uploads` sont exposés : `config/`, `src/`, `routes/`, `database/` et `package.json` sont inaccessibles via HTTP.

## 6. Tests

```powershell
npm test
```
=======
# uniconnect
un réseau social des étudiant pour un partage et communication assurer
>>>>>>> 211e30b204f15acdbd67e348fbcd1037e05f7d94
