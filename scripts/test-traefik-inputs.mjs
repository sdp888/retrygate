import assert from 'node:assert/strict';
import { getTraefikConfig } from '../shared/traefik.ts';

for (const value of [
  'https://user:pass@example.test', 'http://example.test/path',
  'http://example.test?token=x', 'https://example.test#fragment',
  'javascript:alert(1)', 'http://example.test/`);bad()',
]) {
  assert.throws(() => getTraefikConfig({ upstream: value }));
  assert.throws(() => getTraefikConfig({ errorOrigin: value }));
}
for (const value of ['shop.example', 'https://shop.example', 'http://127.0.0.1:8080']) {
  assert.doesNotThrow(() => getTraefikConfig({ domain: value }));
}
for (const value of ['shop.example/path', 'user:pass@shop.example', 'shop.example#fragment', 'shop.example?query=1']) {
  assert.throws(() => getTraefikConfig({ domain: value }));
}
console.log('Traefik origin/domain input guards passed.');
