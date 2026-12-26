// #191 SEC-03b: the one browser response policy for every app response (UI, static files, API, OIDC redirects, probes,
// errors and the framework's own fallback responses). Sources follow an audit of public/: module scripts from self,
// the Google Fonts stylesheet and fonts, a data: favicon, blob: export downloads and same-origin fetch only.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

// No includeSubDomains or preload: the clinic host does not decide for sibling subdomains.
export const HSTS_VALUE = "max-age=31536000";

export const PERMISSIONS_POLICY = ["accelerometer", "autoplay", "bluetooth", "browsing-topics", "camera", "display-capture",
  "geolocation", "gyroscope", "hid", "magnetometer", "microphone", "midi", "payment", "serial", "usb", "xr-spatial-tracking"]
  .map((feature) => `${feature}=()`).join(", ");

// same-origin, not no-referrer: with no-referrer browsers send `Origin: null` on same-origin POSTs, which the request
// guard refuses. External links and the IdP still receive no referrer.
const BASE_HEADERS = Object.freeze({
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": PERMISSIONS_POLICY,
  "X-Frame-Options": "DENY",
});

export function securityHeaders({ tls = false } = {}) {
  return tls ? { ...BASE_HEADERS, "Strict-Transport-Security": HSTS_VALUE } : { ...BASE_HEADERS };
}

// Install first. HSTS follows req.secure: a TLS socket, or X-Forwarded-Proto from a hop trusted by the app's
// `trust proxy` setting (lib/trustProxy.js); an untrusted forwarded protocol is ignored. The policy is set at once and
// reasserted when headers are written, because finalhandler (404s) and serve-static (redirects) replace the CSP with
// their own `default-src 'none'`, which has no frame-ancestors. Other route headers are left alone.
export function securityHeadersMiddleware() {
  return (req, res, next) => {
    const headers = Object.entries(securityHeaders({ tls: req.secure === true }));
    const apply = () => { for (const [name, value] of headers) res.setHeader(name, value); };
    apply();
    const writeHead = res.writeHead;
    res.writeHead = function writeHeadWithPolicy(...args) {
      apply();
      return writeHead.apply(this, args);
    };
    next();
  };
}
