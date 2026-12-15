/**
 * The small page shown in the login popup after the identity provider
 * redirects back. It hands the result to the window that opened it.
 */

/** JSON that is safe inside a <script> element. Plain JSON.stringify is not:
 * a value containing "</script>" would end the element and run as HTML. */
function scriptJson(value: unknown): string {
  // Also the two line separators that JSON allows but older scripts do not.
  const unsafe = new Set(['<', '>', '&', String.fromCharCode(0x2028), String.fromCharCode(0x2029)]);
  return Array.from(JSON.stringify(value), (ch) =>
    unsafe.has(ch) ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch
  ).join('');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthResultPage(params: {
  title: string;
  message: string;
  /** Sent only to this origin, so no other site can receive the session. */
  targetOrigin: string;
  payload: { type: 'PIE_OAUTH_SUCCESS'; token: string; session: unknown } | { type: 'PIE_OAUTH_ERROR'; error: string };
}): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>PIE Trader</title></head>
<body style="font-family:sans-serif;padding:24px;background:#0b1120;color:#f8fafc;">
<h3>${escapeHtml(params.title)}</h3>
<p>${escapeHtml(params.message)}</p>
<script>
if (window.opener) {
  window.opener.postMessage(${scriptJson(params.payload)}, ${scriptJson(params.targetOrigin)});
  window.close();
}
</script>
</body></html>`;
}
