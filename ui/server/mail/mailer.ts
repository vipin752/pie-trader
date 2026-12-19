/** Sends email through the server in SMTP_*: the local test inbox, or a real one. */
import nodemailer from 'nodemailer';

const read = (name: string) => process.env[`SMTP_${name}`]?.trim() ?? '';

export const isMailConfigured = () => Boolean(read('HOST') && read('FROM'));

export async function sendMail(to: string, subject: string, lines: string[], code?: string): Promise<void> {
  const port = Number(read('PORT')) || 587;
  const user = read('USER');
  const transport = nodemailer.createTransport({
    host: read('HOST'),
    port,
    secure: port === 465,
    // A password is never sent over an unencrypted connection.
    requireTLS: Boolean(user) && port !== 465,
    auth: user ? { user, pass: read('PASSWORD') } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  const paragraph = (line: string) => `<p style="margin:0 0 12px">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`;
  const big = code ? `<p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:20px 0">${code}</p>` : '';
  await transport.sendMail({
    from: { name: 'PIE Trader', address: read('FROM') },
    to: { name: '', address: to },
    subject,
    text: [...(code ? [code] : []), ...lines].join('\n\n'),
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a;max-width:480px">${big}${lines.map(paragraph).join('')}</div>`,
  });
}
