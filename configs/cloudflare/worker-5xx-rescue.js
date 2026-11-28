// ============================================================
// RetryGate — перехват сетевых ошибок CDN 520–526 в Cloudflare
// Инструкция: https://retrygate.ru/solutions/cloudflare-521-522-524
// ============================================================
//
// Cloudflare Custom Pages проще подключить в панели (Rules →
// Custom Pages → кастомные страницы 52x), но при необходимости
// гибкой логики можно проксировать запрос через Worker.

export default {
  async fetch(request) {
    const PROJECT_SLUG = 'your-project-slug'; // slug из кабинета RetryGate

    const response = await fetch(request);

    // Перехватываем сетевые коды CDN (origin недоступен)
    if (response.status >= 520 && response.status <= 526) {
      const upstream = await fetch('https://retrygate.ru/p/' + PROJECT_SLUG, {
        headers: { 'X-Error-Code': String(response.status) },
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: upstream.headers,
      });
    }

    return response;
  },
};
