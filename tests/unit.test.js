import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { inspectImageBuffer } from '../src/uploads.js';
import { hashPassword, passwordNeedsRehash, validateNewPassword, verifyPassword } from '../src/auth.js';
import { matchBannedWord } from '../src/settings.js';
import { HttpError, inputBool, inputString, iso, isValidEmail } from '../src/http.js';
import { fullName, presentUser } from '../src/present.js';

test('inspectImageBuffer accepte PNG, GIF, WebP et JPEG valides et rejette les faux fichiers', () => {
  // PNG 1x1 valide
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex',
  );
  assert.deepEqual(inspectImageBuffer(png), { ext: 'png', mime: 'image/png', width: 1, height: 1 });

  // GIF89a 2x3 valide
  const gif = Buffer.from('47494638396102000300800000ffffff0000002c00000000020003000002024401003b', 'hex');
  assert.deepEqual(inspectImageBuffer(gif), { ext: 'gif', mime: 'image/gif', width: 2, height: 3 });

  // WebP VP8X 10x12 valide
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0, 'ascii');
  webp.writeUInt32LE(22, 4);
  webp.write('WEBP', 8, 'ascii');
  webp.write('VP8X', 12, 'ascii');
  webp.writeUInt32LE(10, 16);
  webp.writeUIntLE(9, 24, 3); // width - 1
  webp.writeUIntLE(11, 27, 3); // height - 1
  assert.deepEqual(inspectImageBuffer(webp), { ext: 'webp', mime: 'image/webp', width: 10, height: 12 });

  // JPEG SOF0 16x8 valide
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b080008001001011100ffd9', 'hex');
  assert.deepEqual(inspectImageBuffer(jpeg), { ext: 'jpg', mime: 'image/jpeg', width: 16, height: 8 });

  // Faux fichiers rejetés
  assert.equal(inspectImageBuffer(Buffer.from('<?php echo 1; ?>')), null);
  assert.equal(inspectImageBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(inspectImageBuffer(Buffer.from('ffd8ffe000040000ffd9', 'hex')), null); // JPEG sans SOF
  const zeroPng = Buffer.from(png);
  zeroPng.writeUInt32BE(0, 16);
  assert.equal(inspectImageBuffer(zeroPng), null);
});

test('validation des mots de passe et compatibilité bcrypt PHP ($2y$)', async () => {
  assert.throws(() => validateNewPassword('abc12', 'abc12'), HttpError);
  assert.throws(() => validateNewPassword('abcdefgh', 'abcdefgh'), HttpError);
  assert.throws(() => validateNewPassword('12345678', '12345678'), HttpError);
  assert.throws(() => validateNewPassword('Abcdef12', 'Different12'), HttpError);
  assert.throws(() => validateNewPassword('a'.repeat(72) + '1', 'a'.repeat(72) + '1'), HttpError);
  assert.doesNotThrow(() => validateNewPassword('Université2026', 'Université2026'));

  const hash = await hashPassword('MotDePasse2026');
  assert.equal(await verifyPassword('MotDePasse2026', hash), true);
  assert.equal(await verifyPassword('Mauvais2026', hash), false);
  assert.equal(await verifyPassword('MotDePasse2026', null), false);
  assert.equal(passwordNeedsRehash(hash), false);

  // Empreinte au format PHP PASSWORD_DEFAULT ($2y$)
  const phpStyleHash = hash.replace(/^\$2[ab]\$/, '$2y$');
  assert.equal(await bcrypt.compare('MotDePasse2026', phpStyleHash), true);
  assert.equal(passwordNeedsRehash(phpStyleHash), true);
});

test('filtrage des mots interdits avec limites de mots et caractères spéciaux', () => {
  assert.equal(matchBannedWord('Bonjour spam', 'spam', false), null);
  assert.equal(matchBannedWord('Bonjour SPAM ici', 'spam', true), 'spam');
  assert.equal(matchBannedWord('antispamming', 'spam', true), null);
  assert.equal(matchBannedWord('Visitez c++ gratuit', 'c++', true), 'c++');
  assert.equal(matchBannedWord('Texte propre avec étude', 'insulte\n\nautre', true), null);
});

test('outils HTTP : inputString, inputBool, iso, isValidEmail', () => {
  assert.equal(inputString({ name: '  Jean\0  ' }, 'name', 10, 'Nom'), 'Jean');
  assert.throws(() => inputString({ name: 'TropLongTexte' }, 'name', 5, 'Nom'), HttpError);

  assert.equal(inputBool({ flag: true }, 'flag'), true);
  assert.equal(inputBool({ flag: 'true' }, 'flag'), true);
  assert.equal(inputBool({ flag: '1' }, 'flag'), true);
  assert.equal(inputBool({ flag: 'false' }, 'flag'), false);
  assert.equal(inputBool({ flag: 0 }, 'flag'), false);

  assert.equal(iso('2026-12-04 14:30:00'), '2026-12-04T14:30:00Z');
  assert.equal(iso(null), null);

  assert.equal(isValidEmail('etudiant@unikin.cd'), true);
  assert.equal(isValidEmail('invalide@'), false);
});

test('presentUser applique les règles de confidentialité et de rôle', () => {
  const row = {
    id: 7,
    first_name: 'Amina',
    last_name: 'Kabila',
    username: 'amina.k',
    email: 'amina@unikin.cd',
    role: 'student',
    status: 'validated',
    university: 'Université de Kinshasa',
    faculty: 'Droit',
    study_year: '3e année',
    bio: 'Bonjour',
    skills: '["Droit","Débat"]',
    avatar: null,
    cover: null,
    verified: 1,
    is_private: 1,
    show_university: 0,
    email_notifications: 1,
    created_at: '2026-10-01 08:00:00',
  };

  assert.equal(fullName(row), 'Amina Kabila');

  // Vue par un autre étudiant : université et e-mail masqués
  const asOther = presentUser(row, { id: 9, role: 'student' });
  assert.equal(asOther.university, '');
  assert.equal(asOther.email, undefined);
  assert.equal(asOther.settings, undefined);
  assert.deepEqual(asOther.skills, ['Droit', 'Débat']);

  // Vue par un modérateur/admin : université et e-mail visibles, pas settings
  const asAdmin = presentUser(row, { id: 1, role: 'admin' });
  assert.equal(asAdmin.university, 'Université de Kinshasa');
  assert.equal(asAdmin.email, 'amina@unikin.cd');
  assert.equal(asAdmin.settings, undefined);

  // Vue par soi-même : tout visible y compris settings
  const asSelf = presentUser(row, { id: 7, role: 'student' });
  assert.equal(asSelf.university, 'Université de Kinshasa');
  assert.equal(asSelf.email, 'amina@unikin.cd');
  assert.deepEqual(asSelf.settings, {
    emailNotifications: true,
    privateAccount: true,
    showUniversity: false,
  });
});
