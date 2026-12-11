import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [input, output, slug] = process.argv.slice(2);
if (!input || !output || !/^[a-zA-Z0-9_-]+$/.test(slug || '')) {
  throw new Error('Usage: node scripts/prepare-haproxy-errors.mjs downloaded.html output-directory project-slug');
}
const html = await readFile(input);
const config = html.toString('utf8').match(/<script id="rg-recovery-config" type="application\/json">([^<]+)<\/script>/)?.[1];
if (!config || JSON.parse(config).originalMethod !== 'GET') {
  throw new Error('Use the explicit GET-only export (?safe_get=1) and the provided GET/HEAD-only HAProxy routes');
}
await mkdir(output, { recursive: true });
await writeFile(join(output, `retrygate_${slug}.html`), html);
const statuses = { 429: 'Too Many Requests', 500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
for (const [code, reason] of Object.entries(statuses)) {
  const headers = [
    `HTTP/1.1 ${code} ${reason}`, 'Content-Type: text/html; charset=utf-8',
    'Cache-Control: no-store', 'Retry-After: 120', 'X-RetryGate-Error: 1',
    'X-Robots-Tag: noindex, nofollow', 'Connection: close', `Content-Length: ${html.length}`, '', ''
  ].join('\r\n');
  await writeFile(join(output, `retrygate_${slug}_${code}.http`), Buffer.concat([Buffer.from(headers), html]));
}
console.log(`Prepared GET-only HAProxy files for ${slug}. Validate the HAProxy config before reload.`);
