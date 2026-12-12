export interface TraefikOptions {
  domain?: string;
  upstream?: string;
  errorOrigin?: string;
}

function origin(value: string): URL {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash || !/^[a-zA-Z0-9.:[\]-]+$/.test(parsed.host)) {
    throw new Error('Use a bare HTTP(S) origin without credentials');
  }
  return parsed;
}

// Traefik v2.11 rules. Keep the existing TLS/entryPoint settings on both
// routers when adapting this dynamic configuration to a running deployment.
export function getTraefikConfig(input: TraefikOptions = {}): string {
  const domain = input.domain || 'your-domain.ru';
  const site = origin(domain.includes('://') ? domain : `http://${domain}`);
  const upstream = origin(input.upstream || 'http://127.0.0.1:3000').origin;
  const errors = origin(input.errorOrigin || 'http://retrygate-errors:8080').origin;
  return `# Traefik v2.11 dynamic file provider. Keep your TLS/entryPoints settings.
# Save a trusted GET/HEAD-only RetryGate HTML export as error_page.html on the
# LOCAL error backend. Use a hidden numeric badge for a single static file.
http:
  routers:
    app-html:
      rule: 'Host(\`${site.hostname}\`) && (Method(\`GET\`) || Method(\`HEAD\`)) && HeadersRegexp(\`Accept\`, \`(?i)text/html\`) && !Path(\`/api\`) && !PathPrefix(\`/api/\`) && !HeadersRegexp(\`X-Requested-With\`, \`.+\`) && (!HeadersRegexp(\`Sec-Fetch-Dest\`, \`.+\`) || HeadersRegexp(\`Sec-Fetch-Dest\`, \`^(document|iframe|frame)$\`) || (Method(\`GET\`) && Headers(\`Sec-Fetch-Dest\`, \`empty\`) && Headers(\`X-RetryGate-Probe\`, \`1\`)))'
      priority: 100
      service: app
      middlewares: [retrygate-errors]
    app:
      rule: 'Host(\`${site.hostname}\`)'
      priority: 1
      service: app
  middlewares:
    retrygate-errors:
      errors:
        status: ["429", "500-599"]
        service: retrygate-errors
        query: "/error_page.html"
        # Requires a version supporting this explicit header allowlist.
        errorRequestHeaders: []
  services:
    app:
      loadBalancer:
        servers: [{url: "${upstream}"}]
    retrygate-errors:
      loadBalancer:
        passHostHeader: false
        servers: [{url: "${errors}"}]`;
}

export function getTraefikErrorBackendConfig(): string {
  return `# Local Nginx error backend, not a Traefik file: service.
# Mount error_page.html at /usr/share/nginx/html/error_page.html.
# The HTML/JS is self-contained; optional contact capture/telemetry needs the
# RetryGate API. Download the trusted GET-only export in the cabinet.
server {
    listen 8080;
    access_log off;
    location = /error_page.html {
        limit_except GET HEAD { deny all; }
        root /usr/share/nginx/html;
        add_header Cache-Control "no-store" always;
        add_header Retry-After "120" always;
        add_header X-RetryGate-Error "1" always;
        add_header X-Robots-Tag "noindex, nofollow" always;
        try_files /error_page.html =503;
    }
    location / { return 404; }
}`;
}
