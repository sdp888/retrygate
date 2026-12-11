import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { getNginxConfig, getCaddyConfig, getIngressManifest, getEdgeWorker, getHAProxyConfig, getApacheConfig } from '../shared/integrations.ts';
import { getTraefikConfig, getTraefikErrorBackendConfig } from '../shared/traefik.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const nginx = getNginxConfig();
const maintenance = '# Set the project display mode to hidden for a codeless maintenance screen.\n'
  + '# Only HTML navigation is intercepted; configure API/write maintenance separately.\n'
  + '# Create/remove /var/www/maintenance.enable to enable/disable this HTML screen.\n'
  + nginx.replace('location @retrygate_html_upstream {',
    'location @retrygate_html_upstream {\n        if (-f /var/www/maintenance.enable) { return 503; }');
const outputs = {
  'configs/nginx/retrygate_intercept.conf': nginx,
  'configs/nginx/maintenance_503.conf': maintenance,
  'configs/caddy/Caddyfile': getCaddyConfig(),
  'configs/kubernetes/ingress-with-retrygate.yaml': getIngressManifest(),
  'configs/cloudflare/worker-5xx-rescue.js': getEdgeWorker(),
  'configs/haproxy/haproxy.cfg': getHAProxyConfig(),
  'configs/apache/retrygate.conf': getApacheConfig(),
  'configs/traefik/dynamic.yml': getTraefikConfig(),
  'configs/traefik/error-backend.conf': getTraefikErrorBackendConfig(),
};
let mismatch = false;
for (const [file, text] of Object.entries(outputs)) {
  const path = resolve(root, file);
  const expected = text + '\n';
  if (process.argv.includes('--check')) {
    const actual = await readFile(path, 'utf8').catch(() => '');
    if (actual.replaceAll('\r\n', '\n') !== expected) {
      console.error(`Regenerate ${file}: node scripts/sync-integration-docs.mjs`);
      mismatch = true;
    }
  } else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, expected);
  }
}
if (mismatch) process.exitCode = 1;
