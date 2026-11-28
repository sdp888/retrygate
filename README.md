# RetryGate — публичные конфигурации перехвата ошибок 5xx / 429

[![RetryGate](https://img.shields.io/badge/RetryGate-Страницы_удержания_клиентов-blue)](https://retrygate.ru) [![Лицензия](https://img.shields.io/badge/Лицензия-CC_BY_4.0-green)](#лицензия)

Официальный публичный репозиторий платформы [RetryGate](https://retrygate.ru): готовые конфигурации для перехвата ошибок веб-серверов и очередей на уровне reverse proxy, а также медиа-материалы платформы (схемы, сравнения экранов).

> **RetryGate** превращает экран ошибки `500–507`, `520–526` или очередь `429` в страницу удержания покупателя: она сама ждёт восстановления сайта, возвращает клиента прямо к оплате с сохранением корзины и UTM-меток, собирает контакты за промокод и мгновенно уведомляет вашу команду о сбое.

---

## Зачем нужен перехват на уровне reverse proxy

Классические ошибки самописных заглушек:

| Антипаттерн | Последствие |
|---|---|
| `error_page 502 https://site/502.html` (внешний `302`-редирект) | Затирается URL корзины, теряются `yclid`/UTM-метки; после подъёма клиент по `F5` перезагружает саму заглушку |
| `error_page 503 =200 /maintenance.html` | Поисковые роботы индексируют текст «Ведутся работы» вместо карточек товаров → просадка SEO |
| Шаблон ошибки внутри CMS | Ложится вместе с приложением: когда кончились воркеры PHP-FPM или упал контейнер, жив только прокси |

Правильная схема: пока бэкенд отвечает `2xx` — внешний контур не участвует в трафике (**0 мс оверхеда**). При сбое прокси отдаёт страницу удержания **внутренним подзапросом на том же URL**, передавая фактический код ошибки через заголовок `X-Error-Code`.

Подробные руководства для 14 стеков (Nginx, Angie, Caddy, HAProxy, Traefik, Kubernetes Ingress, Cloudflare, Qrator, DDoS-Guard, StormWall, 1С-Битрикс, WooCommerce и др.) — в открытом справочнике: **[retrygate.ru/solutions](https://retrygate.ru/solutions)**.

---

## Структура репозитория

```
configs/
  nginx/       — перехват 5xx/429 и безопасный режим техработ 503 (Nginx, Angie)
  caddy/       — блок handle_errors для Caddy v2
  kubernetes/  — аннотация custom-http-errors для ingress-nginx
  haproxy/     — автономные errorfile'ы для HAProxy
  traefik/     — errors-middleware для Traefik v2 (Docker Compose / CRD)
  cloudflare/  — Worker для перехвата сетевых 520–526
media/         — схемы архитектуры и сравнения экранов (PNG)
```

## Быстрый старт

1. Зарегистрируйтесь на [retrygate.ru](https://retrygate.ru) (есть бесплатный тариф для 1 домена) и создайте проект — вы получите `your-project-slug`.
2. Выберите конфиг для вашего прокси из `configs/`.
3. Замените `your-project-slug` и `your-domain.ru` на свои значения.
4. Проверьте: `nginx -t && systemctl reload nginx`.

Пример для Nginx:

```nginx
location / {
    proxy_pass http://app_upstream;
    proxy_intercept_errors on;
    error_page 429 500 502 503 504 507 = @retrygate_rescue;
}

location @retrygate_rescue {
    internal;
    proxy_set_header Host retrygate.ru;
    proxy_set_header X-Error-Code $status;
    rewrite ^ /p/your-project-slug break;
    proxy_pass https://retrygate.ru;
}
```

Полезная мелочь: если ваша инфраструктура не должна зависеть даже от внешней сети в момент аварии, в кабинете можно скачать **автономный однофайловый** `error_page.html` (< 35 КБ, без внешних зависимостей) и отдавать его с локального диска — см. закомментированный вариант B в `configs/nginx/retrygate_intercept.conf`.

---

## Лицензия

Конфигурации и медиа-материалы распространяются по лицензии **CC BY 4.0** — можно свободно использовать и адаптировать с указанием ссылки на [retrygate.ru](https://retrygate.ru). Сервис и движок платформы защищены условиями [пользовательского соглашения](https://retrygate.ru/legal/terms).

## Контакты

- Веб-сайт: [https://retrygate.ru](https://retrygate.ru)
- Поддержка: [support@retrygate.ru](mailto:support@retrygate.ru)
- Нашли ошибку в конфиге или придумали улучшение? Откройте Issue или Pull Request — реакция быстрая.
