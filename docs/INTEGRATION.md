# Подключение RetryGate на внешнем HTTP-слое

Исходник конфигураций — [shared/integrations.ts](../shared/integrations.ts). Его используют кабинет, публичные инструкции и настоящие proxy-тесты. Файлы рядом — воспроизводимые примеры, а не отдельные вручную поддерживаемые копии:

```bash
node scripts/sync-integration-docs.mjs
node scripts/sync-integration-docs.mjs --check
node scripts/print-integration.mjs nginx --domain=shop.example.ru --slug=shop
node scripts/print-integration.mjs caddy --domain=shop.example.ru --slug=shop
# Только если приложение предоставляет безопасный GET проверки результата операции:
node scripts/print-integration.mjs nginx --domain=shop.example.ru --slug=shop --recoveryPath=/checkout/status
```

Для Node.js нужен поддерживаемый проектом Node 22.23.4+ или 24+, с встроенным запуском TypeScript. `upstream` — HTTP(S)-адрес существующего сайта без URI; `retrygateOrigin` — origin установки RetryGate. В Nginx оставьте свои TLS-listen и сертификаты. `map` размещается в контексте `http`, `server` — рядом с существующими virtual hosts. Настройки PHP-FPM остаются в исходном веб-сервере: пример внешнего Nginx обращается к его HTTP-порту.

## Контракт страницы ошибки

В штатном режиме посетитель обращается только к своему приложению. RetryGate запрашивается после отказа, отдельным GET без тела исходного запроса, Cookie и Authorization. Пример Nginx также выключает пересылку остальных исходных заголовков; Caddy использует явный список. Исходный URL, параметры, fragment и cookies остаются в браузере на домене сайта. Изменять адрес страницы на `/p/slug` или делать внешний 302 не нужно.

| Заголовок к RetryGate | Назначение |
| --- | --- |
| `X-Error-Code` или `X-Code` | Исходный HTTP 429 или 500–599; он сохраняется в ответе независимо от видимого оформления |
| `X-Original-Method` | Метод исходной браузерной навигации; GET/HEAD допускают автоматический возврат |
| `X-Original-URI` | Исходный путь и query для контекста; параметры запроса могут содержать чувствительные данные, поэтому при необходимости передавайте только путь |
| `X-Format` | Формат исходного запроса от Ingress-NGINX; машинный ответ не должен заменяться HTML |
| `X-RetryGate-Recovery-URL` | Необязательный локальный GET-путь проверки результата операции; только он допускает безопасный переход после POST или при неизвестном методе |

В ответе страницы должны быть исходный статус, `Cache-Control: no-store`, `Retry-After`, `X-RetryGate-Error: 1` и запрет индексации. Режим `hidden` меняет оформление, а не превращает HTTP 503 в 200. Health-проверка не должна считать заглушку восстановленным приложением.

## Выбор маршрутов

По умолчанию Nginx и Caddy включают экран только для GET/HEAD с HTML-навигацией. POST, API, `XMLHttpRequest` и fetch-запросы с `Sec-Fetch-Dest: empty` передаются приложению с исходным ответом. Опция `recoveryPath` включает экран и для HTML POST, но запрос к RetryGate всё равно выполняется новым GET без тела и credentials. Заголовок `X-RetryGate-Recovery-URL` задаёт отдельный безопасный адрес проверки статуса: браузер никогда не повторяет исходный POST. Правила API/AJAX сохраняются и в этом режиме. Добавьте свои API, webhooks, callback оплаты и прочие машинные маршруты в исключения; в примерах отдельно исключён `/api/`. Для старых браузеров/curl без Fetch Metadata используется Accept, поэтому разделение маршрутов остаётся обязательным.

Укажите в проекте дешёвый GET health endpoint, который не отправляет формы, не резервирует товар и не меняет состояние заказа. Он должен возвращать успешный ответ только при готовности нужного пользовательского маршрута. Cookie сессии и серверная корзина продолжают принадлежать приложению: отдельная HTML-страница не реконструирует неотправленные поля и не определяет, завершился ли платёж после таймаута. Автоматический повтор такого POST запрещён; статус заказа проверяется по отдельному безопасному маршруту магазина.

Проверка самого адреса возвращения отправляет `Accept: text/html` и `X-RetryGate-Probe: 1` отдельным безопасным GET. Прокси применяет к ней ту же HTML-политику, даже если браузер помечает fetch как `Sec-Fetch-Dest: empty`: так плановые работы и локальная очередь не выглядят ложным восстановлением. Обычные fetch, API и AJAX остаются на прежнем маршруте; заголовок не разрешает повтор POST. Если настроен отдельный health endpoint, его первая проверка остаётся обычным GET без этого заголовка, чтобы не создавать CORS preflight. После её успеха проверяется и реальный безопасный HTML-путь.

## Caddy

[Caddyfile](../configs/caddy/Caddyfile) содержит оба пути: `handle_response` для обычного HTTP 5xx/429 от приложения и `handle_errors` для ошибки соединения/таймаута. `replace_status` сохраняет первичный код при получении HTML. Одного `handle_errors` недостаточно для HTTP-ответов приложения.

## Kubernetes Ingress-NGINX

[ingress.yaml](../configs/kubernetes/ingress-with-retrygate.yaml) содержит ConfigMap, две реплики default-backend, Service и Ingress; размещайте их в одном namespace с приложением. Обычный ExternalName не заменяет этот backend: он не выполняет rewrite на `/p/slug`, не изолирует Cookie и не проверяет формат ответа.

Stock Ingress-NGINX передаёт `X-Code`, `X-Original-URI` и `X-Format`, но не исходный HTTP-метод. Поэтому backend явно передаёт `UNKNOWN`, и RetryGate не перезагружает произвольный исходный запрос автоматически. Для автоматического возврата передайте достоверный `X-Original-Method` через контролируемый шаблон контроллера либо настройте отдельный безопасный GET-путь. Не добавляйте доверие к заголовку посетителя: значение должно выставляться прокси. До этой настройки используйте понятный экран с поддержкой и ручным безопасным переходом.

Для API не включайте HTML custom errors: используйте отдельные Ingress-ресурсы и правила. Если маршруты одного Ingress смешивают API и интерфейс, сначала разделите правила или настройте представление ошибки на default-backend. Подмена статуса на 200 запрещена.

Первичные документы: [Nginx error_page](https://nginx.org/en/docs/http/ngx_http_core_module.html#error_page), [Caddy handle_errors](https://caddyserver.com/docs/caddyfile/directives/handle_errors), [Caddy interception](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#intercepting-responses), [Ingress-NGINX custom errors](https://kubernetes.github.io/ingress-nginx/user-guide/custom-errors/).


## Автономные GET/HEAD-профили: HAProxy, Apache и Traefik

Общий экспорт `/download/slug` не предполагает, что исходная навигация была GET. Если конфигурация гарантированно ограничивает HTML-экран GET/HEAD, скачайте явный профиль `/download/slug?safe_get=1`. Кабинет показывает отдельную ссылку только во вкладках HAProxy, Apache и Traefik. Для общего WAF этот флаг не включается: там нужно либо ограничение методов на стороне провайдера, либо сохранённый безопасный Recovery URL.

[haproxy.cfg](../configs/haproxy/haproxy.cfg) разделяет HTML GET/HEAD и остальные запросы на два backend. До проверки `haproxy -c` подготовьте файлы:

```bash
node scripts/prepare-haproxy-errors.mjs downloaded.html /etc/haproxy/errors your-project-slug
```

У каждого `.http` свой статус и корректный Content-Length; bare HTML не является errorfile. Поддерживаемые HAProxy коды собственных ошибок используют отдельные errorfiles; HTTP 5xx от приложения заменяются правилами `http-response return`, сохраняя свой код. Буфер в примере увеличен для встраиваемого HTML; учитывайте его расход памяти при выбранном числе соединений.

[apache.conf](../configs/apache/retrygate.conf) для Apache 2.4.47+ включает `ProxyErrorOverride` условно для HTML GET/HEAD, исключает API/AJAX и отдаёт локальный ErrorDocument без перенаправления браузера. Сохраните собственные TLS-настройки, активируйте перечисленные модули и выполните `apachectl configtest`. Для HTTPS-upstream дополнительно нужен mod_ssl.

[traefik.yml](../configs/traefik/dynamic.yml) и [traefik-error-backend.conf](../configs/traefik/error-backend.conf) используют локальный Nginx с `error_page.html`, а не запрос с Cookie в стороннее облако. Пример правил — синтаксис Traefik v2.11; для v3 включите совместимый синтаксис или переведите правила. Требуется поддержка `errorRequestHeaders: []`. Для одного статического HTML на разные HTTP-коды выбирайте скрытый числовой бейдж.

Nginx и Caddy проходят настоящие proxy-контрактные тесты. Для HAProxy, Apache и Traefik здесь нет заявления о выполненной нативной проверке на вашей версии: приведены команды проверки, а перед включением необходим тест разделения GET/HEAD, POST/API и сохранения сессии.
