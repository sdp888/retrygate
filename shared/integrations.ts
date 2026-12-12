export interface IntegrationOptions {
  domain?: string;
  slug?: string;
  upstream?: string;
  retrygateOrigin?: string;
  listen?: string;
  recoveryPath?: string;
}

const errorCodes = [429, ...Array.from({ length: 100 }, (_, index) => 500 + index)];

export function isSafeRecoveryPath(value: string): boolean {
  if (!value) return true;
  if (!value.startsWith('/') || value.startsWith('//') || /[\s\\#{};"'`$<>]/.test(value)) return false;
  try {
    const decoded = decodeURIComponent(value);
    if (/[\x00-\x20\x7f\\]/.test(decoded)) return false;
    const parsed = new URL(value, 'https://recovery.invalid');
    return parsed.origin === 'https://recovery.invalid' && !parsed.hash;
  } catch { return false; }
}

function options(input: IntegrationOptions) {
  const rawDomain = input.domain || 'your-domain.ru';
  if (/[\s{};#$]/.test(rawDomain)) throw new Error('Invalid domain');
  const site = new URL(rawDomain.includes('://') ? rawDomain : `http://${rawDomain}`);
  if (!['https:', 'http:'].includes(site.protocol) || site.username || site.password || site.pathname !== '/' || site.search || site.hash) {
    throw new Error('Use a domain without credentials, path or query');
  }
  const domain = rawDomain.includes('://') ? `${site.protocol}//${site.host}` : site.host;
  const slug = input.slug || 'your-project-slug';
  const upstream = input.upstream || 'http://127.0.0.1:3000';
  const origin = new URL(input.retrygateOrigin || 'https://retrygate.ru');
  if (!/^(?:https?:\/\/)?[a-zA-Z0-9.:[\]-]+$/.test(domain) || !/^[a-zA-Z0-9_-]+$/.test(slug)) {
    throw new Error('Invalid domain or project slug');
  }
  if (!/^https?:\/\/[a-zA-Z0-9.:[\]-]+$/.test(upstream) || !['https:', 'http:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Use an HTTP(S) upstream and a bare RetryGate origin');
  }
  const listen = input.listen || '80';
  if (!/^[a-zA-Z0-9.:[\] ]+$/.test(listen)) throw new Error('Invalid listen address');
  const recoveryPath = input.recoveryPath || '';
  if (!isSafeRecoveryPath(recoveryPath)) throw new Error('Recovery path must be a safe local absolute GET path');
  const recoveryURL = recoveryPath ? new URL(recoveryPath, 'https://recovery.invalid') : null;
  return { domain, slug, upstream, origin: origin.origin, host: origin.host, listen,
    recoveryPath: recoveryURL ? recoveryURL.pathname + recoveryURL.search : '' };
}

function nginxFallback(c: ReturnType<typeof options>, name: string, code: string): string {
  return `    location ${name} {
        internal;
${code === '$retrygate_error' ? '        set $retrygate_source_status $upstream_status;\n' : ''}        proxy_intercept_errors off;
        proxy_method GET;
        proxy_pass_request_body off;
        proxy_pass_request_headers off;
        proxy_set_header Content-Length "";
        proxy_set_header Host ${c.host};
        proxy_set_header X-Error-Code ${code};
        proxy_set_header X-Original-Method $request_method;
        proxy_set_header X-Original-URI $request_uri;
${c.recoveryPath ? `        proxy_set_header X-RetryGate-Recovery-URL "${c.recoveryPath}";\n` : ''}        proxy_ssl_server_name on;
        proxy_ssl_name ${new URL(c.origin).hostname};
        proxy_hide_header Set-Cookie;
        proxy_connect_timeout 3s;
        proxy_read_timeout 5s;
        # A named location cannot have a URI in proxy_pass. Clear the query
        # sent to RetryGate; the visitor keeps the original address and query.
        rewrite ^ /p/${c.slug}? break;
        proxy_pass ${c.origin};
    }`;
}

// The same generators power both the cabinet and public guides. The CLI uses
// these functions for native proxy integration tests, not a second copy.
export function getNginxConfig(input: IntegrationOptions = {}): string {
  const c = options(input);
  return `# Put map in the http {} context. Keep your existing TLS/certificate setup.
map "$request_method:$http_accept:$http_sec_fetch_dest:$http_x_requested_with:$http_x_retrygate_probe" $retrygate_html {
    default 0;
    ~*^(${c.recoveryPath ? 'GET|HEAD|POST' : 'GET|HEAD'}):[^:]*text/html[^:]*:(document|iframe|frame)?::[^:]*$ 1;
    # Only the explicit safe GET recovery probe joins the HTML path when
    # Fetch Metadata says empty. Ordinary fetch/AJAX remains unmodified.
    ~*^GET:[^:]*text/html[^:]*:empty::1$ 1;
}
map $retrygate_source_status $retrygate_error {
    default 503;
    ~(?<retrygate_last_code>429|5[0-9][0-9])$ $retrygate_last_code;
}

server {
    listen ${c.listen};
    server_name ${c.domain.replace(/^https?:\/\//, '')};
    recursive_error_pages on;

    # Keep API, AJAX and payment callbacks on their existing upstream routes.
    location = /api {
        proxy_intercept_errors off;
        proxy_pass ${c.upstream};
        proxy_set_header Host $host;
    }
    location ^~ /api/ {
        proxy_intercept_errors off;
        proxy_pass ${c.upstream};
        proxy_set_header Host $host;
    }

    location / {
        error_page 418 = @retrygate_html_upstream;
        if ($retrygate_html) { return 418; }
        proxy_intercept_errors off;
        proxy_pass ${c.upstream};
        proxy_set_header Host $host;
    }

    location @retrygate_html_upstream {
        proxy_intercept_errors on;
        error_page 429 =429 @retrygate_queue;
        error_page ${errorCodes.filter(code => code >= 500).join(' ')} = @retrygate_rescue;
        proxy_pass ${c.upstream};
        proxy_set_header Host $host;
    }

${nginxFallback(c, '@retrygate_rescue', '$retrygate_error')}

${nginxFallback(c, '@retrygate_queue', '429')}
}`;
}

function caddyFallback(c: ReturnType<typeof options>, code: string): string {
  return `rewrite * /p/${c.slug}?
            reverse_proxy ${c.origin} {
                method GET
                header_up -*
                header_up Host ${c.host}
                header_up X-Error-Code ${code}
                header_up X-Original-Method {http.request.method}
                header_up X-Original-URI {http.request.orig_uri}
${c.recoveryPath ? `                header_up X-RetryGate-Recovery-URL "${c.recoveryPath}"\n` : ''}                header_down -Set-Cookie
                header_down Cache-Control "no-store"
                header_down Retry-After "120"
                replace_status ${code}
            }`;
}

export function getCaddyConfig(input: IntegrationOptions = {}): string {
  const c = options(input);
  return `${c.domain} {
    @html {
        method GET HEAD${c.recoveryPath ? ' POST' : ''}
        header Accept *text/html*
        not path /api /api/*
        not header X-Requested-With XMLHttpRequest
        expression \`{http.request.header.Sec-Fetch-Dest} == "" || {http.request.header.Sec-Fetch-Dest} in ["document", "iframe", "frame"] || ({http.request.method} == "GET" && {http.request.header.Sec-Fetch-Dest} == "empty" && {http.request.header.X-RetryGate-Probe} == "1")\`
    }
    route {
        handle @html {
            reverse_proxy ${c.upstream} {
                @failed status 429 5xx
                handle_response @failed {
                    vars retrygate_code {rp.status_code}
                    ${caddyFallback(c, '{http.vars.retrygate_code}')}
                }
            }
        }
        handle {
            reverse_proxy ${c.upstream}
        }
    }
    # Transport/dial failures do not produce an upstream HTTP response.
    handle_errors {
        @html_error {
            method GET HEAD${c.recoveryPath ? ' POST' : ''}
            header Accept *text/html*
            not path /api /api/*
            not header X-Requested-With XMLHttpRequest
            expression \`({err.status_code} >= 500 || {err.status_code} == 429) && ({http.request.header.Sec-Fetch-Dest} == "" || {http.request.header.Sec-Fetch-Dest} in ["document", "iframe", "frame"] || ({http.request.method} == "GET" && {http.request.header.Sec-Fetch-Dest} == "empty" && {http.request.header.X-RetryGate-Probe} == "1"))\`
        }
        handle @html_error {
            ${caddyFallback(c, '{err.status_code}')}
        }
        handle {
            respond "{err.status_code} {err.status_text}" {err.status_code}
        }
    }
}`;
}

export function getIngressManifest(input: IntegrationOptions = {}): string {
  const c = options(input);
  return `# Apply in the SAME namespace as app-service. This backend is a page proxy,
# not ExternalName: it rewrites / to the project and strips visitor credentials.
# Stock ingress-nginx does not forward the original HTTP method to its error
# backend. UNKNOWN deliberately disables automatic page replay; configure a
# safe recovery URL in RetryGate, or forward X-Original-Method in the controller
# template before enabling automatic recovery for HTML GET navigation.
apiVersion: v1
kind: ConfigMap
metadata:
  name: retrygate-error-proxy
data:
  default.conf: |
    server {
        listen 8080;
        location = /healthz { return 200 "ok"; }
        location / {
            proxy_method GET;
            proxy_pass_request_body off;
            proxy_pass_request_headers off;
            proxy_set_header Content-Length "";
            proxy_set_header Host ${c.host};
            proxy_set_header X-Code $http_x_code;
            proxy_set_header X-Original-Method UNKNOWN;
            proxy_set_header X-Original-URI $http_x_original_uri;
            proxy_set_header X-Format $http_x_format;
${c.recoveryPath ? `            proxy_set_header X-RetryGate-Recovery-URL "${c.recoveryPath}";\n` : ''}            proxy_ssl_server_name on;
            proxy_ssl_name ${new URL(c.origin).hostname};
            proxy_hide_header Set-Cookie;
            rewrite ^ /p/${c.slug}? break;
            proxy_pass ${c.origin};
        }
    }
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: retrygate-error-proxy
spec:
  replicas: 2
  selector:
    matchLabels: {app: retrygate-error-proxy}
  template:
    metadata:
      labels: {app: retrygate-error-proxy}
    spec:
      containers:
        - name: nginx
          image: nginx:stable-alpine
          ports: [{containerPort: 8080}]
          readinessProbe:
            httpGet: {path: /healthz, port: 8080}
          volumeMounts:
            - {name: config, mountPath: /etc/nginx/conf.d, readOnly: true}
      volumes:
        - name: config
          configMap: {name: retrygate-error-proxy}
---
apiVersion: v1
kind: Service
metadata:
  name: retrygate-error-proxy
spec:
  selector: {app: retrygate-error-proxy}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: app-ingress
  annotations:
    nginx.ingress.kubernetes.io/custom-http-errors: "${errorCodes.join(',')}"
    nginx.ingress.kubernetes.io/default-backend: retrygate-error-proxy
spec:
  ingressClassName: nginx
  rules:
    - host: ${c.domain.replace(/^https?:\/\//, '')}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: app-service
                port: {number: 80}`;
}

export function getEdgeWorker(input: IntegrationOptions = {}): string {
  const c = options(input);
  return `export default {
  async fetch(request) {
    const url = new URL(request.url);
    const html = ["GET", "HEAD"${c.recoveryPath ? ', "POST"' : ''}].includes(request.method)
      && (request.headers.get("Accept") || "").includes("text/html")
      && url.pathname !== "/api" && !url.pathname.startsWith("/api/")
      && request.headers.get("X-Requested-With") !== "XMLHttpRequest"
      && (["", "document", "iframe", "frame"].includes(request.headers.get("Sec-Fetch-Dest") || "")
        || (request.method === "GET" && request.headers.get("Sec-Fetch-Dest") === "empty"
          && request.headers.get("X-RetryGate-Probe") === "1"));
    let response;
    try { response = await fetch(request); }
    catch (error) {
      if (!html) throw error;
      response = new Response(null, {status: 502});
    }
    if (!html || (response.status !== 429 && response.status < 500)) return response;
    let rescue;
    try {
      rescue = await fetch("${c.origin}/p/${c.slug}", {
        method: "GET",
        headers: {
          "X-Error-Code": String(response.status),
          "X-Original-Method": request.method,
          "X-Original-URI": url.pathname + url.search${c.recoveryPath ? `,\n          "X-RetryGate-Recovery-URL": "${c.recoveryPath}"` : ''}
        },
        redirect: "error"
      });
      if (rescue.headers.get("X-RetryGate-Error") !== "1") return response;
    } catch { return response; }
    const headers = new Headers(rescue.headers);
    headers.delete("Set-Cookie");
    headers.set("Cache-Control", "no-store");
    headers.set("Retry-After", response.headers.get("Retry-After") || "120");
    return new Response(request.method === "HEAD" ? null : rescue.body, {
      status: response.status, headers
    });
  }
};`;
}

export function getHAProxyConfig(input: IntegrationOptions = {}): string {
  const c = options(input);
  const upstream = new URL(c.upstream);
  const upstreamAddress = `${upstream.hostname}:${upstream.port || (upstream.protocol === 'https:' ? '443' : '80')}`;
  const codes = [429, 500, 501, 502, 503, 504];
  return `# Export the GET-only profile: /download/${c.slug}?safe_get=1
# Prepare .http files with separate status lines, not bare HTML:
# node scripts/prepare-haproxy-errors.mjs downloaded.html /etc/haproxy/errors ${c.slug}
# Keep your existing TLS bind/certificates. Validate with haproxy -c -f haproxy.cfg.
global
    tune.bufsize 131072

defaults
    mode http
    timeout connect 3s
    timeout client 30s
    timeout server 30s

http-errors retrygate_pages
${codes.map(code => `    errorfile ${code} /etc/haproxy/errors/retrygate_${c.slug}_${code}.http`).join('\n')}

frontend web
    bind :80
    acl rg_method method GET HEAD
    acl rg_html req.hdr_sub(Accept) -i text/html
    acl rg_api path /api
    acl rg_api path_beg /api/
    acl rg_ajax req.hdr(X-Requested-With) -i XMLHttpRequest
    acl rg_document req.hdr_cnt(Sec-Fetch-Dest) eq 0
    acl rg_document req.hdr(Sec-Fetch-Dest) -m str document iframe frame
    acl rg_probe_method method GET
    acl rg_probe req.hdr(X-RetryGate-Probe) -m str 1
    acl rg_probe_dest req.hdr(Sec-Fetch-Dest) -m str empty
    use_backend web_html if rg_method rg_html !rg_api !rg_ajax rg_document
    use_backend web_html if rg_probe_method rg_html !rg_api !rg_ajax rg_probe rg_probe_dest
    default_backend web_raw

backend web_raw
    server app ${upstreamAddress}${upstream.protocol === 'https:' ? ' ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt' : ''} check

backend web_html
    errorfiles retrygate_pages
${codes.map(code => `    http-response return status ${code} errorfiles retrygate_pages if { status ${code} }`).join('\n')}
    # Other application 5xx are served from the raw HTML file with their own status.
${errorCodes.filter(code => !codes.includes(code)).map(code => `    http-response return status ${code} content-type "text/html; charset=utf-8" hdr Cache-Control no-store hdr Retry-After 120 file /etc/haproxy/errors/retrygate_${c.slug}.html if { status ${code} }`).join('\n')}
    server app ${upstreamAddress}${upstream.protocol === 'https:' ? ' ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt' : ''} check`;
}

export function getApacheConfig(input: IntegrationOptions = {}): string {
  const c = options(input);
  return `# Apache 2.4.47+, mod_proxy, mod_proxy_http, mod_headers, mod_alias.
# Export /download/${c.slug}?safe_get=1 and install it at the path below.
# Keep the existing TLS VirtualHost/certificate configuration.
<VirtualHost *:80>
    ServerName ${c.domain.replace(/^https?:\/\//, '')}
    ProxyPreserveHost On
    ProxyErrorOverride Off
${c.upstream.startsWith('https:') ? '    SSLProxyEngine On\n' : ''}    <If "%{REQUEST_METHOD} in {'GET', 'HEAD'} && req('Accept') =~ m#text/html# && %{REQUEST_URI} !~ m#^/api(?:/|$)# && req('X-Requested-With') != 'XMLHttpRequest' && (req('Sec-Fetch-Dest') in {'', 'document', 'iframe', 'frame'} || (%{REQUEST_METHOD} == 'GET' && req('Sec-Fetch-Dest') == 'empty' && req('X-RetryGate-Probe') == '1'))">
        ProxyErrorOverride On ${errorCodes.join(' ')}
    </If>
    ProxyPass /_retrygate_rescue !
    Alias /_retrygate_rescue /var/www/errors/retrygate_${c.slug}.html
    <Directory /var/www/errors>
        Require all granted
        Options -Indexes
        Header always set Cache-Control "no-store"
        Header always set Retry-After "120"
        Header always set X-RetryGate-Error "1"
        Header always set X-Robots-Tag "noindex, nofollow"
    </Directory>
${errorCodes.map(code => `    ErrorDocument ${code} /_retrygate_rescue`).join('\n')}
    ProxyPass / ${c.upstream}/
    ProxyPassReverse / ${c.upstream}/
</VirtualHost>`;
}
