import http from 'node:http';
import type { NextFunction, Request, Response } from 'express';

const ALLOWED = /^\/(realms\/pie-trader|resources)\//;

/** Only Keycloak's sign-in pages. Its admin side must never pass. */
export function isSignInPath(url: string): boolean {
  const path = url.split('?')[0];
  // Refuse anything Keycloak could read as another path than we do.
  if (/[;\\]|%(2e|2f|5c|3b|25|00)|\/\//i.test(path)) return false;
  return ALLOWED.test(path) && new URL(path, 'http://x').pathname === path;
}

/**
 * Lets one public address serve the website and the sign-in pages. Used when
 * this computer is shared (scripts/share.sh); on a server Caddy does it.
 */
export function signInPages(keycloakUrl: string, publicUrl: string) {
  const target = new URL(keycloakUrl);
  const site = new URL(publicUrl);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!/^\/(realms|resources|admin)(\/|$)/i.test(req.path)) return next();
    if (!isSignInPath(req.originalUrl)) {
      res.status(404).end();
      return;
    }
    const { forwarded: _forwarded, ...headers } = req.headers;
    const forward = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: req.originalUrl,
        method: req.method,
        headers: {
          ...headers,
          host: site.host,
          'x-forwarded-for': req.ip ?? '',
          'x-forwarded-host': site.host,
          'x-forwarded-proto': site.protocol.slice(0, -1),
          'x-forwarded-port': site.port || '443',
        },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      }
    );
    forward.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.status(502).send('The sign-in page is not running. Try again in a minute.');
    });
    res.on('close', () => forward.destroy());
    req.pipe(forward);
  };
}
