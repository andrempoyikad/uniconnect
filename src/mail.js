/*
 * UniConnect — envoi d'e-mails en texte brut via Nodemailer (SMTP / Mailpit).
 */
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { setting } from './settings.js';
import { isValidEmail } from './http.js';

let transporter = null;

export function mailEnabled() {
  return Boolean(config('mail.enabled', false));
}

function getTransporter() {
  if (!transporter) {
    const m = config('mail');
    const options = {
      host: m.smtpHost || '127.0.0.1',
      port: Number(m.smtpPort || 1025),
      secure: Boolean(m.smtpSecure),
    };
    if (m.smtpUser) {
      options.auth = { user: m.smtpUser, pass: m.smtpPass || '' };
    } else {
      options.tls = { rejectUnauthorized: false };
    }
    transporter = nodemailer.createTransport(options);
  }
  return transporter;
}

export async function sendMail(to, subject, body) {
  if (!mailEnabled() || !isValidEmail(to)) {
    return false;
  }
  const fromEmail = String(config('mail.from', 'no-reply@localhost'));
  const rawSiteName = String((await setting('siteName')) || 'UniConnect');
  const siteName = rawSiteName.replace(/[\r\n"]+/g, '') || 'UniConnect';
  const text = String(body || '').replace(/\r\n?/g, '\n');

  try {
    await getTransporter().sendMail({
      from: `"${siteName}" <${fromEmail}>`,
      to,
      subject,
      text,
    });
    return true;
  } catch (err) {
    console.error(`[UniConnect] Échec de l'envoi d'un e-mail à ${to} :`, err.message);
    return false;
  }
}
