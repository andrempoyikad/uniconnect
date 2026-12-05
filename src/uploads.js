/*
 * UniConnect — enregistrement sécurisé des images envoyées (avatars, couvertures, publications).
 * Vérification des octets magiques et dimensions réelles avant écriture sur disque (nom aléatoire).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { APP_ROOT } from './config.js';
import { abort, invalid } from './http.js';
import { maxImageBytes, setting } from './settings.js';

export const ALLOWED_UPLOAD_DIRS = new Set(['posts', 'avatars', 'covers']);
const MAX_HARD_UPLOAD_BYTES = 12 * 1024 * 1024; // Plafond Multer avant contrôle du paramètre dynamique maxImageSize

export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_HARD_UPLOAD_BYTES,
    files: 4,
    fields: 30,
  },
});

/**
 * Inspecte le tampon binaire pour confirmer qu'il s'agit d'une image JPG, PNG, WebP ou GIF valide
 * et qu'elle possède des dimensions non nulles. Renvoie { ext, mime, width, height } ou null.
 */
export function inspectImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // PNG : 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) {
      return { ext: 'png', mime: 'image/png', width, height };
    }
    return null;
  }

  // GIF : GIF87a ou GIF89a
  const header6 = buf.toString('ascii', 0, 6);
  if (buf.length >= 10 && (header6 === 'GIF87a' || header6 === 'GIF89a')) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) {
      return { ext: 'gif', mime: 'image/gif', width, height };
    }
    return null;
  }

  // WebP : RIFF....WEBP
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { ext: 'webp', mime: 'image/webp', width, height };
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { ext: 'webp', mime: 'image/webp', width, height };
    } else if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + buf.readUIntLE(24, 3);
      const height = 1 + buf.readUIntLE(27, 3);
      if (width > 0 && height > 0) return { ext: 'webp', mime: 'image/webp', width, height };
    }
    return null;
  }

  // JPEG : FF D8 FF ... marqueur SOF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) {
          return { ext: 'jpg', mime: 'image/jpeg', width, height };
        }
        return null;
      }
      offset += segLen;
    }
  }

  return null;
}

/** Récupère un fichier envoyé par Multer (upload.single ou upload.fields). */
export function getUploadedFile(req, field) {
  if (req.file && req.file.fieldname === field) {
    return req.file;
  }
  if (req.files && Array.isArray(req.files[field]) && req.files[field][0]) {
    return req.files[field][0];
  }
  return null;
}

/** Enregistre le fichier du champ `field` dans uploads/`dir` et renvoie son chemin relatif (ou null si absent). */
export async function storeUploadedImage(req, field, dir) {
  if (!ALLOWED_UPLOAD_DIRS.has(dir)) {
    abort(500, 'Répertoire de destination invalide.');
  }
  const file = getUploadedFile(req, field);
  if (!file) {
    return null;
  }
  const limitBytes = await maxImageBytes();
  const limitMb = Math.max(1, Number(await setting('maxImageSize')) || 5);
  if (file.size > limitBytes) {
    invalid(field, `Image trop lourde : ${limitMb} Mo maximum.`);
  }
  const info = inspectImageBuffer(file.buffer);
  if (!info) {
    invalid(field, 'Format non pris en charge : JPG, PNG, WebP ou GIF uniquement.');
  }

  const filename = `${crypto.randomBytes(16).toString('hex')}.${info.ext}`;
  const relative = `uploads/${dir}/${filename}`;
  const absolute = path.join(APP_ROOT, 'uploads', dir, filename);

  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, file.buffer);
  return relative;
}

/** Supprime un fichier précédemment envoyé (uniquement dans uploads/). */
export async function deleteUpload(relative) {
  if (!relative || typeof relative !== 'string') return;
  if (!relative.startsWith('uploads/') || relative.includes('..')) return;
  const resolvedRoot = path.resolve(APP_ROOT, 'uploads');
  const resolvedTarget = path.resolve(APP_ROOT, relative);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) return;
  await fs.unlink(resolvedTarget).catch(() => {});
}
