import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'retrygate-haproxy-test-'));
const fixture = join(directory, 'page.html');
const output = join(directory, 'errors');
const helper = fileURLToPath(new URL('./prepare-haproxy-errors.mjs', import.meta.url));
const page = method => `<html><script id="rg-recovery-config" type="application/json">${JSON.stringify({ originalMethod: method })}</script><body>Ожидание восстановления 🛠️</body></html>`;
try {
  await writeFile(fixture, page('UNKNOWN'));
  const unsafe = spawnSync(process.execPath, [helper, fixture, output, 'test'], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(unsafe.status, 0, 'unknown original method must not become a GET-only export');
  const html = Buffer.from(page('GET'));
  await writeFile(fixture, html);
  const safe = spawnSync(process.execPath, [helper, fixture, output, 'test'], { encoding: 'utf8', windowsHide: true });
  assert.equal(safe.status, 0, safe.stderr);
  assert.deepEqual(await readFile(join(output, 'retrygate_test.html')), html);
  const files = (await readdir(output)).filter(name => name.endsWith('.http'));
  assert.equal(files.length, 6);
  for (const file of files) {
    const response = await readFile(join(output, file));
    const boundary = response.indexOf('\r\n\r\n');
    assert.ok(boundary > 0);
    const headers = response.subarray(0, boundary).toString('ascii');
    const body = response.subarray(boundary + 4);
    assert.match(headers, /^HTTP\/1\.1 (429|50[0-4]) /);
    assert.equal(Number(headers.match(/Content-Length: (\d+)/)?.[1]), body.length);
    assert.match(headers, /Cache-Control: no-store/);
    assert.match(headers, /X-RetryGate-Error: 1/);
    assert.deepEqual(body, html, 'UTF-8 body must be byte-exact');
  }
  console.log('HAProxy HTTP export boundaries and byte lengths passed.');
} finally {
  const absolute = resolve(directory);
  if (!absolute.startsWith(resolve(tmpdir()) + sep) || !basename(absolute).startsWith('retrygate-haproxy-test-')) throw new Error('Refusing to clean an unexpected path');
  await rm(absolute, { recursive: true, force: true });
}
