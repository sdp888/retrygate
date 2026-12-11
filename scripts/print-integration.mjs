import { getNginxConfig, getCaddyConfig, getIngressManifest, getEdgeWorker, getHAProxyConfig, getApacheConfig } from '../shared/integrations.ts';
import { getTraefikConfig, getTraefikErrorBackendConfig } from '../shared/traefik.ts';

const [kind, ...args] = process.argv.slice(2);
const options = Object.fromEntries(args.map(arg => {
  const match = arg.match(/^--([a-zA-Z]+)=(.*)$/);
  if (!match) throw new Error(`Expected --option=value, received ${arg}`);
  return [match[1], match[2]];
}));
const generators = { nginx: getNginxConfig, caddy: getCaddyConfig, ingress: getIngressManifest, edge: getEdgeWorker, haproxy: getHAProxyConfig, apache: getApacheConfig, traefik: getTraefikConfig, traefikBackend: getTraefikErrorBackendConfig };
if (!(kind in generators)) throw new Error('Choose nginx, caddy, ingress, edge, haproxy, apache, traefik or traefikBackend');
process.stdout.write(generators[kind](options) + '\n');
