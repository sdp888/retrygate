import assert from 'node:assert/strict';
import { getEdgeWorker, getNginxConfig, getCaddyConfig, getIngressManifest, isSafeRecoveryPath } from '../shared/integrations.ts';

const { default: worker } = await import('data:text/javascript,' + encodeURIComponent(getEdgeWorker({ slug: 'shop' })));
const originalFetch = globalThis.fetch;
let cases = 0;
async function check(request, origin, verify, selectedWorker = worker) {
  const calls = [];
  globalThis.fetch = async (target, options) => {
    calls.push({ target, options });
    if (calls.length === 1) {
      if (origin instanceof Error) throw origin;
      return origin;
    }
    return new Response('<html>RetryGate</html>', { status: 503, headers: {
      'Content-Type': 'text/html', 'X-RetryGate-Error': '1', 'Set-Cookie': 'leak=1'
    } });
  };
  const result = await selectedWorker.fetch(request);
  await verify(result, calls);
  cases++;
}
const html = { Accept: 'text/html', Cookie: 'cart=session-123', Authorization: 'Bearer private' };
try {
  await check(new Request('https://shop.example/cart?utm_source=mail&x=1', { headers: html }),
    new Response('normal', { status: 200, headers: { 'Set-Cookie': 'cart=retained' } }),
    async (result, calls) => {
      assert.equal(calls.length, 1);
      assert.equal(await result.text(), 'normal');
      assert.equal(result.headers.get('Set-Cookie'), 'cart=retained');
    });
  for (const code of [429, 500, 507, 521, 526, 599]) {
    await check(new Request('https://shop.example/cart?utm_source=mail&x=1', { headers: html }),
      new Response('failed origin', { status: code, headers: { 'Retry-After': '37' } }),
      async (result, calls) => {
        assert.equal(result.status, code);
        assert.equal(result.headers.get('Retry-After'), '37');
        assert.equal(result.headers.get('Cache-Control'), 'no-store');
        assert.equal(result.headers.get('Set-Cookie'), null);
        assert.equal(await result.text(), '<html>RetryGate</html>');
        assert.equal(calls.length, 2);
        assert.equal(calls[0].target.headers.get('Cookie'), 'cart=session-123');
        assert.equal(calls[0].target.headers.get('Authorization'), 'Bearer private');
        assert.equal(calls[1].target, 'https://retrygate.ru/p/shop');
        assert.equal(calls[1].options.method, 'GET');
        assert.equal(calls[1].options.body, undefined);
        assert.deepEqual(Object.keys(calls[1].options.headers).sort(), ['X-Error-Code', 'X-Original-Method', 'X-Original-URI']);
        assert.equal(calls[1].options.headers['X-Original-URI'], '/cart?utm_source=mail&x=1');
        assert.equal(calls[1].options.headers['X-Error-Code'], String(code));
      });
  }
  await check(new Request('https://shop.example/cart', { headers: {
    ...html, 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '1'
  } }), new Response('maintenance', { status: 503 }), async (result, calls) => {
    assert.equal(result.status, 503);
    assert.equal(calls.length, 2);
    assert.equal(await result.text(), '<html>RetryGate</html>');
    assert.equal(calls[1].options.headers['X-RetryGate-Probe'], undefined);
  });
  for (const request of [
    new Request('https://shop.example/checkout/pay', { method: 'POST', headers: html, body: 'payment=once' }),
    new Request('https://shop.example/api?code=503', { headers: html }),
    new Request('https://shop.example/api/orders', { headers: html }),
    new Request('https://shop.example/cart', { headers: { ...html, 'X-Requested-With': 'XMLHttpRequest' } }),
    new Request('https://shop.example/cart', { headers: { ...html, 'Sec-Fetch-Dest': 'empty' } }),
    new Request('https://shop.example/cart', { headers: { Accept: 'application/json' } }),
    new Request('https://shop.example/api', { headers: { ...html, 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '1' } }),
    new Request('https://shop.example/cart', { headers: { ...html, 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '0' } }),
    new Request('https://shop.example/cart', { headers: { ...html, 'Sec-Fetch-Dest': 'script', 'X-RetryGate-Probe': '1' } }),
    new Request('https://shop.example/cart', { headers: { ...html, 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '1', 'X-Requested-With': 'XMLHttpRequest' } }),
    new Request('https://shop.example/cart', { headers: { Accept: 'application/json', 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '1' } }),
  ]) {
    await check(request, new Response('{"error":"origin"}', { status: 503 }), async (result, calls) => {
      assert.equal(result.status, 503);
      assert.equal(await result.text(), '{"error":"origin"}');
      assert.equal(calls.length, 1);
    });
  }
  await check(new Request('https://shop.example/cart', { method: 'HEAD', headers: html }),
    new Response(null, { status: 503 }), async (result, calls) => {
      assert.equal(result.status, 503);
      assert.equal(await result.text(), '');
      assert.equal(calls[1].options.method, 'GET');
      assert.equal(calls[1].options.headers['X-Original-Method'], 'HEAD');
    });
  await check(new Request('https://shop.example/cart', { headers: html }),
    new TypeError('origin unreachable'), async (result, calls) => {
      assert.equal(result.status, 502);
      assert.equal(calls.length, 2);
    });
  const preserved = new Response('original failure', { status: 504 });
  let count = 0;
  globalThis.fetch = async () => ++count === 1 ? preserved : Promise.reject(new Error('RetryGate unreachable'));
  assert.equal(await worker.fetch(new Request('https://shop.example/cart', { headers: html })), preserved);
  cases++;
  const { default: postWorker } = await import('data:text/javascript,' + encodeURIComponent(getEdgeWorker({ slug: 'shop', recoveryPath: '/checkout/status' })));
  await check(new Request('https://shop.example/checkout/pay?source=mail', { method: 'POST', headers: html, body: 'payment=once' }),
    new Response('payment status unknown', { status: 504 }), async (result, calls) => {
      assert.equal(result.status, 504);
      assert.equal(calls.length, 2);
      assert.equal(await calls[0].target.text(), 'payment=once');
      assert.equal(calls[0].target.method, 'POST');
      assert.equal(calls[1].options.method, 'GET');
      assert.equal(calls[1].options.body, undefined);
      assert.equal(calls[1].options.headers['X-Original-Method'], 'POST');
      assert.equal(calls[1].options.headers['X-RetryGate-Recovery-URL'], '/checkout/status');
      assert.equal(calls[1].options.headers.Cookie, undefined);
      assert.equal(calls[1].options.headers.Authorization, undefined);
    }, postWorker);
  await check(new Request('https://shop.example/checkout/pay', { method: 'POST', headers: {
    ...html, 'Sec-Fetch-Dest': 'empty', 'X-RetryGate-Probe': '1'
  }, body: 'payment=once' }), new Response('payment status unknown', { status: 503 }), async (result, calls) => {
    assert.equal(calls.length, 1, 'a probe header cannot turn a fetch POST into navigation');
    assert.equal(await result.text(), 'payment status unknown');
  }, postWorker);
  for (const unsafe of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/path#fragment', '/path\r\nX-Injected:1', '/%0aevil', '/\\evil', '/path;return', '/$uri', '/%5cevil', '/%broken']) {
    assert.equal(isSafeRecoveryPath(unsafe), false, unsafe);
    for (const generate of [getEdgeWorker, getNginxConfig, getCaddyConfig, getIngressManifest]) {
      assert.throws(() => generate({ recoveryPath: unsafe }), /safe local absolute GET path/);
    }
    cases++;
  }
  for (const safe of ['', '/', '/checkout/status?source=retrygate', '/кабинет/статус']) {
    assert.equal(isSafeRecoveryPath(safe), true, safe);
    cases++;
  }
  console.log(`Edge integration behavior passed (${cases} cases).`);
} finally {
  globalThis.fetch = originalFetch;
}
