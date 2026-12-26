# Workstream State — frontend stabilization

Workstream: frontend_stabilization
Workstream-State: current
Date: 2026-12-26
Branch: `claude/github-connection-q4t7zr`
Pull Request: none yet (branch is pushed, no PR opened)

## Why this file exists

This branch carried 13 unmerged commits of frontend/tax-engine work done on
2026-08-27 that were never registered anywhere in the machine state layer: not
in `ACTIVE_WORK.json`, not in any `docs/workstreams/` entry, and with no PR. It
was invisible to `npm run resume`, which is exactly the failure mode Resume Gate
v1.3 exists to prevent. Registering it now.

Main has since merged Project Ready Guard and Resume Gate v1.3; that
infrastructure was merged into this branch in `6f2285d` so the branch is current
with main and passes the gate.

## Durable work already present on this branch

All of the following is committed and pushed. It is **not** in `main` and must
not be reconstructed from memory.

- **Prettier** (`ac64fa5`) — `.prettierrc.json` / `.prettierignore`, `src/**`
  (excluding shadcn `components/ui/**`) and `server/**` formatted;
  `format` / `format:check` scripts; `format:check` wired into both
  `ci.yml` and `deploy-pages.yml`.
- **Tax rules resolved by year** (`ec563d7`) — replaced the hardcoded
  `TAX_2026` object with a `TAX_RULES_BY_YEAR` registry + `resolveTaxRules(year)`.
  A year with no registered rules no longer silently misapplies stale
  constants: it falls back to the latest known year *and* pushes a visible
  warning note. `TAX_2026` kept as a backward-compatible alias. No figures for
  2027+ were invented — only the seam and the honest fallback.
  - Fixed a real latent bug found by this change: `quarterlyAdvances(store,
    ops, year)` already accepted a year (the UI has a year selector) but never
    forwarded it to `calcTax`, so quarterly advances were always computed with
    the current hardcoded rules regardless of the selected year.
- **Marketplace credential encryption at rest** (`c6792b8`) —
  `src/lib/secretCrypto.ts`: PBKDF2 → AES-GCM 256 via WebCrypto. Opt-in; the
  passphrase is never persisted and the derived key lives only in tab memory.
  `saveState` became async and serialized (a queue) so fast successive edits
  can't finish encrypting out of order and clobber a newer write.
  `ApiCredential.secret?` / `AppState.credentialsSalt?` are both optional, so
  existing plaintext installs keep working until a user opts in.
  Deliberately does **not** defend against live XSS while unlocked — it closes
  passive reads of the stored value (DevTools, an extension enumerating
  storage, profile access, an old unencrypted export).
- **Test coverage** — 0 → 45 tests across `tax.test.ts`,
  `organizationTax.test.ts`, `secretCrypto.test.ts`, `storage.test.ts`,
  `taxCalendar.test.ts` (`ec563d7`, `c6792b8`, `9769918`). Covers the 2026 tax
  engine, the year-fallback behavior, credential crypto round-trips and the
  save-queue ordering guarantee, and the obligations calendar (deadline
  statuses, payment settlement, cumulative USN quarterly advances, patent
  installments, summary aggregation).
- **Code-splitting** (`a2ad4b1`) — all six sections behind `React.lazy()` +
  one `Suspense`; `xlsx` (the heaviest dependency) moved to a dynamic
  `import()` inside `parseReportFile`. Killed the "chunk larger than 500 kB"
  warning that had been in every build: largest initial chunk went 823 kB →
  312 kB, with `xlsx` as a separate 429 kB chunk most sessions never fetch.
  Verified by actually driving the built app in headless Chromium through all
  six nav sections, not just by reading build output.
- **A false-positive finding, investigated and closed** (`72fb021`) — the
  "insurance only for IP" gate in `buildTaxCalendar` reads `store.legalForm`
  rather than `organization.legalForm`. This was initially flagged as a bug;
  deeper inspection showed `organization.legalForm` is write-once at creation
  and never editable, while `store.legalForm` is what the user actually edits
  in Settings and what `tax.ts`'s OSNO calculation already keys off. "Fixing"
  it would have been a regression. No code changed; the misleading comment in
  the test was corrected so this isn't re-flagged.
- **Адрес сервера синхронизации настраивается** (2026-10-13) — в
  `src/sections/Connections.tsx` он был жёстко задан как
  `http://localhost:8787`. Запрос уходит из браузера, то есть с устройства
  пользователя, поэтому при размещении приложения на отдельном сервере
  (домашнем, VPS) телефон или ноутбук искал бы сервер синхронизации у себя, и
  подключения не работали бы ни при какой серверной настройке. Теперь читается
  `VITE_SYNC_SERVER_URL` на этапе сборки, со старым значением как fallback —
  локальная разработка не меняется. Проверено: сборка с заданной переменной
  действительно вшивает адрес в бандл.
- **Инструкция по размещению на своём сервере** (2026-10-13) —
  `docs/deployment/HOME_SERVER.md`: задание для серверного специалиста. Фиксирует
  два жёстких ограничения, которые иначе всплывают уже на развёртывании: HTTPS
  обязателен (шифрование ключей использует WebCrypto, он работает только в
  secure context), и сервер синхронизации не имеет авторизации, поэтому контур
  не публикуется в интернет.
- **Сервер синхронизации слушает loopback по умолчанию** (2026-10-13) —
  `server/index.mjs` вызывал `app.listen(port, cb)`, то есть слушал все
  интерфейсы, хотя README обещает `localhost`. У сервера нет авторизации, и при
  размещении на домашнем сервере порт 8787 оказался бы открыт в локальной сети.
  Теперь по умолчанию `127.0.0.1`, с переопределением через `HOST` как
  осознанным выбором. Проверено запуском: loopback отвечает, LAN-интерфейс
  отказывает в соединении.
- **Пропорциональное распределение взносов УСН/ПСН больше не врёт молча**
  (2026-10-13) — `calcOrganizationTax` делит взносы между режимами по
  ФАКТИЧЕСКОЙ выручке точек, а базу дополнительного 1% считает по
  ПОТЕНЦИАЛЬНОМУ доходу патента. Это два  разных показателя, и так и должно быть.
  Но если по патентной точке операции не введены, её фактическая выручка равна
  нулю, и `proportional` молча ведёт себя как `usn`: весь вычет уходит на УСН,
  аванс по УСН занижается, а патент платится целиком. Теперь в этом случае
  summary несёт явное предупреждение с перечислением точек. Математика не
  изменена сознательно: выбор методики распределения — вопрос к бухгалтеру,
  а не к калькулятору. +3 теста (45 → 48).
- **Resume Gate v1.3 merged in** (`6f2285d`) — see the commit for how the
  `package.json` and `README.md` conflicts were resolved.

## Verification status

Green on this branch head as of 2026-10-13: `npx tsc -b --noEmit`,
`npm run lint`, `npm run format:check`, `npm test` (45/45),
`npm run build`, `npm run resume` → `RESUME_VERDICT=PASS`.

GitHub Actions CI has **never** run on this branch: the workflows trigger on
`pull_request` or `push` to `main`, and no PR was ever opened. All verification
above is local only.

## Revenue view and bank connectors (2026-12-26, `5c0eaca`)

The owner asked for a narrower, more frequent question than tax: **how much did
I earn this year, from everywhere** — marketplaces, the retail shop, and
payments that arrive outside any marketplace.

- **`src/sections/Revenue.tsx`** — new landing section. Headline revenue for the
  period, comparison with the previous period, a month-by-month stacked chart
  and a source table. Year / quarter / month, filterable by store.
- **`src/lib/revenue.ts`** (+ 13 tests) — the aggregation. Periods, by-source and
  by-month breakdowns, and an explicit `excluded` block so the gap between money
  on the account and revenue is visible rather than mysterious.
- **Sources are now wider than marketplaces.** `Operation.source` (optional) and
  `Operation.marketplace` (now optional) coexist; read it as
  `op.source ?? op.marketplace`. `storage.ts` backfills `source` and `flow` on
  load, so existing local data is unchanged.
- **Double-count guard.** An Ozon sale is revenue when the marketplace report
  lands; the payout of that sale into the bank is the *same money arriving*.
  Every operation carries a `flow`, and `sumOps` — the single funnel every tax
  calculation passes through — now counts only `flow === 'revenue'`. Operations
  without `flow` predate banks and remain revenue. Without this, connecting a
  bank would have silently doubled the tax base.
- **`src/lib/bankStatement.ts`** (+ 16 tests) — parser for the
  `1CClientBankExchange` file that every Russian bank exports, plus the
  classifier that decides revenue / marketplace payout / own transfer / other.
  Marketplace payouts are matched on counterparty name and payment purpose, not
  on hardcoded INNs, because inventing INNs would fail quietly.
- **`server/banks.mjs` + `/api/bank/*`** — Точка Банк connector (accounts list,
  Init Statement, polled Get Statement). Read-only by construction.
- **`src/sections/BankConnections.tsx`** — token and account entry per bank,
  file upload for all banks, and an honest per-bank note about what is actually
  possible.
- **Chart palette is deliberately not brand colours** (`revenueSources.ts`):
  Ozon and Озон Банк are the same blue and Альфа and Яндекс Маркет nearly the
  same red, so the sources would have merged. Validated categorical palette,
  assigned per source in fixed order so filtering never repaints survivors.

- **`docs/deployment/HOME_SERVER.md` updated** for this work: the sync server is
  now also a proxy to Точка Банк (`enter.tochka.com` added to the outbound
  hosts), the file-statement path is documented as the one that works for
  Альфа and Озон Банк, bank tokens are required read-only, and acceptance now
  includes loading a real statement file and seeing the revenue screen fill.
  The machine-specific task for the owner's iMac (address, login) is
  deliberately **not** in the repository: it is public, and operational facts
  belong in the private `thechai_space`.

### Bank connectivity as it actually is (checked, not recalled)

| Bank | Reality | What the robot does |
|---|---|---|
| Точка | Public API, JWT issued by the owner in the internet bank | Real connector |
| Альфа-Банк | API exists but opens only by request: contract, certificate, H2H | File statement |
| Озон Банк | No public statement API found; 1С:ДиректБанк and file export | File statement |

So the file path is the primary importer, not a fallback: it works today for all
three without waiting on anyone.

### Not yet verified

The Точка response mapping is written from the documented API, **not** exercised
against a live response — the documentation host was unreachable from the build
environment and the bank cannot be called without the owner's token. It is
written to fail loudly: if the response shape differs, it throws with the actual
response keys rather than producing zeros. First real sync on the owner's
machine is what confirms it.

## Развёртывание на домашнем сервере (2026-12-26)

Новая версия **развёрнута и работает** на домашнем сервере владельца. Это
первое развёртывание разделов «Выручка» и «Банк и выписки».

### Что выяснилось про сервер — важно для следующей сессии

Предположения, с которых легко начать и ошибиться:

- **Сервер — не macOS.** Это Ubuntu 24.04 LTS на Intel-железе. Раздел 5.4
  (launchd, Homebrew, pmset, Bonjour) к нему не применяется вообще.
- **Приложение уже было развёрнуто** ранее по первому заданию, и это
  обнаружилось только при осмотре. Порты 80 и 443 были заняты. Попытка
  поставить Caddy «с нуля», как предполагал первоначальный план, сломала бы
  работающую установку.
- **На машине работают посторонние production-сервисы** — несколько
  PostgreSQL, Directus, n8n, туннели, чужие каталоги. Любые действия должны
  ограничиваться собственным compose-проектом. Никаких `docker system prune`
  и `docker compose down` без `-p`.
- **Node на хосте не установлен.** Сборка идёт одноразовым контейнером.
- **Порт 8787 на хосте занят посторонним сервисом**, поэтому сервер
  синхронизации слушает другой порт внутри docker-сети.

Архитектура развёртывания (без адресов и учётных данных) описана в
`docs/deployment/HOME_SERVER.md`, раздел 5.5. Операционные факты — адрес,
логин, каталоги — намеренно не в этом репозитории: он публичный, их место в
приватном `thechai_space`.

### Что сделано и проверено

- Исходники обновлены до `eb03187`, `dist` пересобран, контейнер
  синхронизации перезапущен.
- `/sync/api/health` отвечает.
- `/sync/api/bank/capabilities` отвечает `{"ok":true,"apiBanks":["tochka"]}` —
  доказательство, что запущен именно новый серверный код, а не только
  обновлены файлы на диске.
- Приложение открывается в браузере владельца, разделы «Выручка» и «Банк и
  выписки» присутствуют и отрисовываются.

### Что осталось непроверенным

- Пункты приёмки, требующие данных владельца: реальный API-ключ
  маркетплейса, реальный файл банковской выписки. Ключи и токены по условиям
  задачи не должны попадать ни на сервер, ни к помощнику.
- Доверен ли самоподписанный сертификат на клиентской машине. Оговорка про
  зависимость шифрования ключей от этого — ошибочна, см. раздел про права
  ключей и сертификат ниже: WebCrypto работает и на недоверенном сертификате,
  потому что secure context определяется схемой `https`, а не валидностью
  сертификата. Доверие нужно ради того, чтобы предупреждение не возвращалось.
- ~~Индикатор доступности сервера синхронизации в разделе «Подключения API» со
  стороны браузера.~~ **CORS подтверждён 2026-12-26 с машины владельца:**
  preflight `OPTIONS /sync/api/test` с `Origin: https://<адрес>` возвращает
  `204` и `Access-Control-Allow-Origin: https://<адрес>`. Значит
  `ALLOWED_ORIGINS` при развёртывании задан верно — в коде этого адреса в
  `defaultOrigins` нет, так что умолчание бы не сработало. Проверять это
  курлом без заголовка `Origin` бесполезно: `/api/health` и
  `/api/bank/capabilities` отвечают и при неверном списке. Сам индикатор в
  интерфейсе владелец ещё не смотрел, но причина, по которой он мог бы гореть
  красным, снята.
- Соответствие полей в ответе Точка Банка — живого ответа по-прежнему никто
  не видел.

## Права API-ключей и сертификат (2026-12-26, вторая сессия)

Владелец попросил подключить API «с максимальными правами» и убрать ругань
браузера на сертификат. Сделано по документации, не по памяти.

### Исправлена ошибка в справке по ключам (`src/lib/marketplaces.ts`)

- **Яндекс Маркет — это была настоящая ошибка.** В справке стояло «создайте
  API-Key с правом `finance-and-accounting` или `all-methods:read-only`».
  Коннектор вызывает `POST /v2/campaigns/{id}/stats/orders`, а этот метод в
  финансовый доступ **не входит**: документация метода перечисляет
  `inventory-and-order-processing`, его read-only вариант, `all-methods` и
  `all-methods:read-only`. Владелец, выдавший только финансовый доступ, получил
  бы отказ и не понял почему. Теперь в справке `all-methods:read-only` и явная
  оговорка, что одного финансового доступа мало.
- **Ozon** — роль названа своим именем: `Admin read only`. Все методы чтения,
  ни одного метода записи.
- **Wildberries** — уровень «Только чтение» плюс **обязательная** категория
  «Статистика»: `reportDetailByPeriod` живёт именно в ней. Без неё
  синхронизация отрабатывает без ошибки и возвращает пусто, что читается как
  поломка робота. Добавлено предупреждение про ограниченный срок жизни токена.

«Максимальные права» трактуются как «максимум чтения, ноль записи». Это не
осторожность ради осторожности: робот по конструкции не вызывает ни одного
изменяющего метода, поэтому право записи не даёт ему ничего, только риск.

### `docs/API_KEYS.md` — инструкция для владельца

Отдельный файл простым языком: где брать ключ по каждому маркетплейсу, что
именно отметить, что скопировать, что робот с этим делает, и раздел «если не
сошлось» с тремя типовыми причинами (нет категории «Статистика» у WB, узкий
доступ у Яндекса, истёкший ключ). Секретов не содержит.

### Сертификат: п. 4 и новый п. 5.6 в `HOME_SERVER.md`

Браузер ругается по **двум** независимым причинам, и чинить надо обе:

1. **В сертификате нет адреса.** С 2017 года браузеры читают адрес только из
   `subjectAltName`; сертификат без SAN отвергается, **даже будучи доверенным**.
   Для доступа по IP нужна запись `IP:<адрес>`, именно `IP:`, не `DNS:`.
2. **Сертификат не доверен на клиентском устройстве** — доверие ставится на
   Mac и на телефоне по отдельности, не на сервере.

**Исправление собственной ошибки, сделанное в той же сессии.** Сначала здесь и
в руководстве было записано, что работа «через предупреждение» не годится,
потому что WebCrypto на недоверенной странице может быть недоступен. Это
неверно. Проверено запуском headless Chromium на локальном HTTPS-сервере с
самоподписанным сертификатом: после перехода через предупреждение
`window.isSecureContext` равен `true`, `crypto.subtle` доступен, PBKDF2 +
AES-GCM отрабатывают. Так и должно быть по спецификации Secure Contexts:
доверенность origin определяется схемой `https`, а не валидностью сертификата.

Практический итог: **шифрование ключей паролем не зависит от доверия к
сертификату.** Прежняя формулировка в этом файле («от этого зависит шифрование
ключей паролем») снята как ошибочная. Доверие к сертификату остаётся желательным
по другим причинам: предупреждение возвращается в каждой сессии браузера и на
недоверенной странице не работают service workers.

П. 5.6 даёт три шага: диагностика отдаваемого сертификата одной командой
`openssl s_client`, перевыпуск с `-addext subjectAltName=IP:...` и `-days 3650`,
доверие на Mac через `security add-trusted-cert`. Для iOS записан третий,
неочевидный шаг: после установки профиля надо включить полное доверие в
Настройки → Основные → Об этом устройстве → Доверие сертификатам, иначе профиль
установится, а сайту устройство не поверит.

Названо и предпочтительное решение: свой домен + Let's Encrypt по DNS-01.
DNS-01 не требует входящего порта, домен может указывать на серый адрес, и
контур от этого наружу не открывается.

### Прочее

- `api.avito.ru` добавлен в список исходящих хостов в п. 3: коннектор Авито в
  коде есть, а хоста в списке не было — подключение Авито упало бы на закрытом
  исходящем трафике.

Проверено на этой ветке: `npx tsc -b --noEmit`, `npm run lint`,
`npm run format:check`, `npm test` (77/77).

### Чего эта работа НЕ закрывает

Ни один ключ не проверен живым запросом: ключей нет ни у помощника, ни на
сервере, и по условиям задачи не должно быть. Названия разделов в кабинетах
маркетплейсов за 2024–2026 менялись (у WB как минимум дважды), поэтому в справке
даны и альтернативные названия. Точное расположение пунктов подтверждается
только самим кабинетом.

## Коннектор Ozon мёртв — установлено живым запросом (2026-12-26)

Владелец выпустил настоящий read-only ключ Ozon (роль `Admin read only`),
вставил его в «Подключения API» и нажал «Проверить». Ответ:

```
HTTP 404: 404 page not found
```

Не 401 и не 403. Авторизация ни при чём: Ozon убрал сам адрес.

`server/marketplaces.mjs` построен целиком на
`POST https://api-seller.ozon.ru/v3/finance/transaction/list` — на нём и
`ozonSync`, и `ozonTest`. По сообщениям профильных изданий метод отключён
8 сентября 2026 вместе с `/v3/finance/transaction/totals`; замена — методы
начислений `/v1/finance/accrual/by-day`, `/accrual/postings`, `/accrual/types`.
Названия из вторичных источников, официально не подтверждены.

Переписывание отправлено отдельной сессией в ветку `claude/ozon-accruals`.

### Документацию маркетплейсов из облачного окружения прочитать нельзя

Это не настройка, которую можно поправить, и следующей сессии не надо тратить
на это время. `docs.ozon.ru`, `dev.wildberries.ru` и `yandex.ru` в разрешённых
хостах окружения **уже есть**, но сайты отбивают автоматические запросы:
`docs.ozon.ru` уводит в бесконечный редирект с параметром `__rr`,
`dev.wildberries.ru` отвечает `498`. `api-seller.ozon.ru` в список не входит.
WebFetch упирается в то же самое. В браузере владельца всё открывается.

Отсюда рабочий приём, уже применённый к Точке: писать по документации из
вторичных источников, но падать с показом РЕАЛЬНЫХ ключей ответа при
несовпадении формата. Молчаливый ноль в налоговом приложении хуже падения:
владелец решит, что продаж не было.

### Кнопка «Проверить» проверяет не то у WB и Яндекса

Для Ozon ответ оказался однозначным случайно: `ozonTest` дёргал ровно тот
метод, которым пользуется синхронизация. Для двух других это не так:

- `wbTest` обращается к `https://statistics-api.wildberries.ru/ping`, а
  синхронизация — к `/api/v5/supplier/reportDetailByPeriod`. Пинг ответит
  даже если отчёт отключён или закрыт тарифом.
- `yandexTest` обращается к `GET /v2/campaigns/{id}`, а синхронизация — к
  `POST /v2/campaigns/{id}/stats/orders`. Это разные методы с разными
  требованиями к доступам ключа.

То есть у WB и Яндекса зелёная «Проверить» ничего не доказывает, и выяснить
состояние можно только запуском синхронизации. Проверка должна дёргать тот же
метод, что и синхронизация, иначе она создаёт ложную уверенность. Не
исправлено.

## Отчёт WB о реализации переехал в «Финансы» (2026-12-26, ветка `claude/wb-statistics-api`)

Владелец выпустил настоящий токен WB (уровень «Только чтение», категория
«Статистика»), вставил и нажал «Синхронизировать». Ответ:

```
HTTP 404: {"detail":"Please consult the https://dev.wildberries.ru/openapi/api-information","origin":"ag-statistics","status":404,"statusText":"Not Found","title":"path not found"}
```

Токен рабочий: `/ping` на `statistics-api.wildberries.ru` проходит. Шлюз
статистики жив (`origin: ag-statistics`) и отвечает, что метода на нём нет.

### Что установлено

**Подтверждено** (релиз-ноты WB от 15.04.2026 + Go-SDK
`eslazarev/wildberries-sdk`, сгенерированный OpenAPI-генератором прямо из
спецификации WB — файлы `model_sales_reports_detailed_req.go`,
`model_sales_reports_detailed_res.go`, `configuration.go` читаются с
`raw.githubusercontent.com`, который из окружения доступен):

- новый адрес — `POST https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed`;
- параметры ушли из query-строки в тело JSON: `dateFrom`, `dateTo` (обязательные),
  `limit`, `rrdId`, `period`, `fields` (необязательные);
- поля ответа переименованы в camelCase, денежные приходят **строками**:
  `rr_dt` → `rrDate`, `supplier_oper_name` → `sellerOperName`,
  `retail_amount` → `retailAmount`, `ppvz_for_pay` → `forPay`,
  `ppvz_sales_commission` → `ppvzSalesCommission`,
  `delivery_rub` → `deliveryService` («Услуги по доставке товара покупателю»),
  `rebill_logistic_cost` → `rebillLogisticCost`, `storage_fee` → `paidStorage`,
  `acceptance` → `paidAcceptance`, `penalty` и `deduction` без изменений;
- пагинация курсором по `rrdId` до ответа `204`;
- метод требует токена с категорией **«Финансы»**. Токена категории
  «Статистика» для него не хватает.
- внимание на ловушку: `deliveryAmount` в новом ответе — это **количество**
  доставок (`int32`), а не рубли. Рубли логистики лежат в `deliveryService`.

**Предположение** (вторичные источники, живым запросом никто не проверял):

- старый `GET /api/v5/supplier/reportDetailByPeriod` отключён окончательно, а не
  временно сломан; даты отключения в источниках расходятся (15.07.2026 против
  июня и сентября 2026);
- 404 на новом адресе может означать как «метода снова нет», так и «у токена
  нет категории «Финансы»» — различить их по ответу нельзя, поэтому код
  сообщает обе причины сразу;
- у нового метода нет ограничения периода в 30 дней (в спецификации его нет,
  но и подтверждения, что длинный период принимается, тоже нет) — код шлёт
  период одним запросом;
- `GET /api/v1/supplier/sales` в «Статистике» жив и работает токеном категории
  «Статистика»;
- резервный `/supplier/sales` не помечен в источниках как отключённый.

### Что сделано в `server/marketplaces.mjs`

Правились только `wbSync`, `wbSyncByReport`, `wbSyncBySales`, `wbTest` и
добавленные рядом WB-локальные помощники. Общие `apiFetch`, `DayBucket`,
`toDay`, `SYNCERS`, `TESTERS` и коннекторы Ozon, Яндекса, Авито не тронуты.

- `wbSyncByReport` переведён на новый POST-метод с курсором по `rrdId`,
  паузой 61 с между страницами (лимит WB — один запрос в минуту) и потолком в
  6 страниц: при переполнении падает с требованием сократить период, а не
  теряет хвост выручки молча.
- Разбор строки вынесен в экспортируемую `wbReportRowsToEntries` и намеренно
  строг: нет даты, нет `sellerOperName`, нет разбираемого `retailAmount` у
  продажи, нечисловые деньги, ответ не списком — падение с перечислением
  РЕАЛЬНЫХ ключей ответа (приём из `server/banks.mjs`).
- Убрана подмена `retail_amount ?? ppvz_for_pay`. Выручка для УСН 6% — то, что
  заплатил покупатель (`retailAmount`); `forPay` занижал базу ровно на
  комиссию WB. Теперь отсутствие `retailAmount` у продажи — ошибка, а не
  тихая подстановка.
- Добавлена защита от тихого нуля при переименовании операций: если строки
  есть, продаж и возвратов нет ни одной, а незнакомые «обоснования для оплаты»
  встречаются — падение со списком этих обоснований.
- `wbTest` больше **не** дёргает `/ping`. Он шлёт тот же POST в тот же
  `finance-api` за один вчерашний день с `limit: 1`. Пустой отчёт — валидный
  ответ («метод есть, токен принят»). 401/403, 404 и 429 разворачиваются в
  текст с инструкцией. Ложного зелёного «Подключено» на мёртвом коннекторе
  больше нет.
- Автоматической подмены основного отчёта резервом **нет**. При 404 код
  объясняет обе возможные причины и прямо пишет, что приближённый резерв не
  включается сам. Резерв `wbSyncBySales` вызывается только при явном
  `allowSalesFallback: true` и помечает каждую операцию
  `note: 'API: wb (РЕЗЕРВ /supplier/sales: комиссия приближённая, не отчёт о реализации)'`.
  Сам `wbSyncBySales` тоже стал строгим: требует `finishedPrice` и `forPay`,
  подстановки `?? priceWithDisc` больше нет.

Тесты: `server/marketplaces.wb.test.mjs`, 21 проверка — разбор нового формата,
терпимость к старому snake_case и числам, возвраты, служебные строки, шесть
сценариев неожиданного формата, и то, что `wbTest` ходит POST-ом в
`finance-api`, а не в `/ping`. Весь прогон: 100 тестов в 8 файлах,
`tsc -b --noEmit`, `lint`, `format:check`, `build` зелёные.

### Что осталось открытым

1. **Владельцу нужен новый токен WB с категорией «Финансы»** (уровень «Только
   чтение»). Нынешний токен категории «Статистика» для отчёта о реализации не
   подойдёт — это следует из спецификации WB, но живым запросом не проверено.
   Проверка: вставить новый токен в «Подключения API» → WB → «Проверить».
   Зелёное теперь что-то значит: оно означает, что отчёт реально отвечает.
2. Названия полей взяты из сгенерированной по спецификации WB модели, но на
   живом ответе не сверялись. Если WB вернёт что-то другое, синхронизация
   упадёт с перечислением реальных ключей — это и есть способ их сверить.
3. Включение резерва `/supplier/sales` требует продуктового решения: один
   пробрасывающий `allowSalesFallback` аргумент в `validate()` в
   `server/index.mjs` плюс переключатель в интерфейсе. Намеренно не сделано:
   `server/index.mjs` вне согласованной области правок, а молчаливый резерв
   запрещён.
4. `yandexTest` по-прежнему дёргает не тот метод, что `yandexSync`
   (`GET /v2/campaigns/{id}` против `POST /v2/campaigns/{id}/stats/orders`).
   Та же ложная уверенность, что была у WB. Не исправлено.

## Current blocker

No technical blocker. The open question is a product/ownership decision, not an
engineering one:

This branch improves the **client-only localStorage MVP**. PR #3 restores the
**real multi-tenant PostgreSQL backend** that already runs on Hetzner. These are
two different architectures for the same product, and nobody has decided how
they converge. Merging this branch is safe in isolation (it touches no backend
and no production surface), but it invests further in the localStorage path that
PR #3 is designed to replace.

## ONE NEXT ACTION

Владелец выпускает в кабинете WB новый токен с категорией **«Финансы»**
(уровень «Только чтение»), вставляет его в «Подключения API» → WB и жмёт
«Проверить». Кнопка теперь дёргает тот же метод, что и синхронизация, поэтому
её ответ что-то значит: зелёное — отчёт о реализации отвечает; красное —
в тексте написано, что именно не так. Затем «Синхронизировать» за один месяц.

Затем, прежним пунктом: владелец выпускает ключи по `docs/API_KEYS.md` и чинит сертификат по п. 5.6
руководства, начиная с диагностики: `openssl s_client` показывает, есть ли в
сертификате `subjectAltName` с IP. Дальше — приёмка на реальных данных.

Затем, прежним пунктом: confirm the Точка Банк field mapping against one real
response: on the machine
that can reach the bank, start the sync server, enter a read-only JWT and press
«Загрузить счета», then load one month of statement. Either it works and the
mapping is confirmed, or it throws with the real response keys and they get
fixed. Until that happens, the Точка connector is unverified; the file import
is the path that is known to work.

Still open from before, unchanged: whether this branch merges to `main` as-is or
is re-scoped once the PR #3 backend becomes the real data source. Do not open a
PR or merge without that decision.

## Safety / stop condition

- this branch touches **no** production surface: no Hetzner, no PostgreSQL, no
  `server/production/`, no DNS/Caddy/UFW, no deployment config;
- do not merge this branch into PR #3's recovery branch or vice versa — they are
  separate workstreams with separate gates;
- credential encryption is opt-in by design; do not silently force-migrate
  existing users' stored keys;
- the passphrase is unrecoverable by design — losing it means the stored
  credentials are unreadable and must be re-entered.
- bank tokens must be issued **read-only** (Точка: `ReadStatements`,
  `ReadAccounts`); the robot calls no payment method and must never gain one;
- do not hardcode counterparty INNs for marketplace detection — matching is by
  name and payment purpose, and a wrong INN would misclassify money silently;
- do not remove the `flow` filter in `sumOps`: it is the only thing standing
  between a connected bank account and a doubled tax base.
- do not point `wbTest` back at `https://statistics-api.wildberries.ru/ping`, and
  do not give any `*Test` a method the matching `*Sync` does not use: a ping
  answers even on a dead connector, and that green badge is exactly how the WB
  connector stayed broken unnoticed;
- do not restore the `retailAmount ?? forPay` style fallback in the WB report
  parser: `forPay` is net of commission, and on УСН 6% commission does not
  reduce the tax base, so the substitution understates it by the whole commission;
- do not let `wbSync` fall back to `/supplier/sales` automatically: its
  commission is a guess and its data lives 90 days. If the fallback is ever
  wired to the UI, the per-operation `note` marker must stay.
