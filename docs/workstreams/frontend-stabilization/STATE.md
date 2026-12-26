# Workstream State — frontend stabilization

Workstream: frontend_stabilization
Workstream-State: current
Date: 2026-12-26
Branch: `claude/ozon-accruals` (отведена от `claude/github-connection-q4t7zr`)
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

## Незадокументированная работа, найденная на этой ветке (2026-12-26)

Resume Gate показал `STATE stale after scoped changes` по файлам
`src/sections/Organizations.tsx`, `src/sections/Settings.tsx`,
`src/lib/organizationTax.test.ts`. Причина — коммит **`e940824`** «fix: let a
store be attached to an organization, and say so when it is not»: он лежит на
этой ветке, меняет 199 строк в трёх файлах и **нигде в этом файле не описан**.
Это ровно тот сбой непрерывности, ради которого Resume Gate и существует.

Я его не восстанавливаю по памяти и не пересказываю: я его не делал и живьём не
проверял. Фиксирую факт, чтобы следующая сессия не приняла его за свою работу и
не переписала заново. Сессия-автор: см. `Claude-Session` в теле коммита.

Отдельно важно: коммит этого файла с разделом про Ozon ниже **снимет жалобу
гейта**, потому что гейт сравнивает изменения с последним коммитом, тронувшим
STATE.md. Работа от этого описанной не станет. Разобрать `e940824` и дописать
сюда — отдельный пункт.

## Коннектор Ozon переписан на методы начислений (2026-12-26, ветка `claude/ozon-accruals`)

### Что случилось

Коннектор Ozon был мёртв. Владелец вставил настоящий ключ с ролью **Admin read
only** и нажал «Проверить» — ответ `HTTP 404: 404 page not found`. Не 401 и не
403: авторизация ни при чём, Ozon убрал сам адрес. Прежний код был построен
целиком на `POST /v3/finance/transaction/list` — и `ozonSync`, и `ozonTest`.

По сообщениям профильных изданий метод отключён 8 сентября 2026 вместе с
`/v3/finance/transaction/totals`. Одна из найденных реализаций называет другую
дату, 6 июля 2026. Официального анонса Ozon я не видел: дата для нас
безразлична, факт отключения подтверждён живым запросом.

### Что сделано

`server/marketplaces.mjs`, блок OZON переписан целиком:

- `ozonSync` — `POST /v1/finance/accrual/by-day`, по одному дню за запрос,
  пагинация по `last_id`, пауза 300 мс между запросами (как на Wildberries),
  повтор при 429 с учётом `Retry-After` (до 3 попыток, ожидание 1…60 с).
  Период длиннее 400 дней отклоняется с объяснением: это 400 запросов подряд.
- `ozonTest` — `POST /v1/finance/accrual/types`. Самый дешёвый из новых
  методов: без даты, без пагинации, маленький ответ. Его задача — отличить
  «ключ не тот» (401/403) от «метода нет» (404). 429 трактуется как успех:
  запрос дошёл через авторизацию до счётчика частоты, значит и адрес живой, и
  ключ принят.
- `ozonExplain` превращает голый код в причину: 404 — «метода нет, ключ ни при
  чём, роботу нужна новая версия»; 401/403 — «ключ не принят, нужна роль Admin
  read only».
- Контракт с фронтендом сохранён: массив по дням с полями `date`, `revenue`,
  `commission`, `logistics`, `ads`, `otherExpenses`, `note`. `DayBucket` не
  тронут, поэтому Wildberries, Яндекс и Авито не затронуты вовсе.
- `src/lib/tax.ts` не тронут: фильтр `flow === 'revenue'` в `sumOps` на месте.
- ИНН контрагентов не захардкожены (их тут и не появлялось).
- Все вызовы — POST-выборки, ни одного изменяющего метода.

Тесты: `server/marketplaces.test.mjs`, 28 штук. Это первый тест на серверный
код вообще. Ни один существующий тест не отключён: 79 → 107.

### Откуда взяты имена полей

Документацию Ozon из среды сборки прочитать нельзя: `docs.ozon.ru` отбивает
автоматические запросы бесконечным редиректом с параметром `__rr`,
`api-seller.ozon.ru` прокси не пускает, ключа у помощника нет и по условиям
проекта не будет. Поэтому поля взяты не из документации, а из **двух
независимых работающих реализаций**, которые вызывают эти методы в бою и
совпадают между собой:

- `DeviceIngineering/ozon-mcp-server`, файл `ozon_mcp/client.py` — разбор ответа;
- `madex1/ozon-seller-mcp`, файл `server.py` — тело запроса.

Совпадают у обеих: тело `{"date": "YYYY-MM-DD"}`, пагинация по `last_id`, ответ
`{"accruals": [...], "last_id": "..."}`, внутри начисления `total_amount`
(объект `{"amount": "-21.75", "currency": "RUB"}`), `accrued_category` со
значениями `ITEM` / `POSTING` / `NON_ITEM`, удержания в
`posting.products[].delivery.services[]` и `item_fees.fees[].fees[]` с полями
`type_id` и `accrued`, справочник типов в `accrual_types[]` с `id` /
`description` / `name`. Числа иногда приходят обёрнутыми в protobuf-строку
вида `value:"0.420000"` — робот их разворачивает.

Вторичные источники (`mp-index.ru`, `selsup.ru`, `api-master.ru`,
`interpreter.ru`) из окружения не открылись: DNS не резолвится. Выводы из их
поисковых аннотаций в код не закладывались.

### Главное допущение, которое подтвердит только первый запуск

**Имя поля с ценой, которую заплатил покупатель, неизвестно.** Ни одна из двух
реализаций его не читает. Это критично: выручка для УСН 6% — полная цена
покупателя, а не сумма к перечислению; комиссия маркетплейса доход не
уменьшает. Единственное подтверждённое денежное поле — `total_amount`, и по
вторичным источникам оно нетто (цена минус комиссия минус логистика).
Подставить его в выручку значит занизить базу и получить недоимку с пенями.
Угадать имя тоже нельзя: поле с похожим названием может оказаться ценой из
прайса, а не фактически уплаченной, и ошибка будет молчаливой.

Поэтому константа `OZON_REVENUE_PATH` **пуста сознательно**, и синхронизация
падает на первом же начислении категории `ITEM`, выводя фактический список
путей до полей ответа. Это и есть способ узнать имя поля: один запуск на ключе
владельца. Для разовой проверки без пересборки есть переменная окружения
`OZON_ACCRUAL_REVENUE_PATH` (синтаксис: `posting.products[].имя_поля`, `[]`
означает суммирование по массиву).

В тексте ошибки нет значений — только имена полей: в ответе есть названия
товаров, и вываливать их в лог незачем.

### Баллы

Отдельного типа начисления для баллов ни в одном источнике не видно. Но
справочник `/v1/finance/accrual/types` — это буквально перечень типов с
названиями, поэтому робот ищет баллы по названию типа (`/балл|бонус/i`) и
складывает их в **отдельное поле `pointsForDiscounts`**, которое не входит ни в
выручку, ни в один из расходных столбцов. В заметку дня пишется сумма и фраза
«решение за бухгалтером». Робот не решает, куда их отнести: ФНС баллы продавца
доходом не считает, а классификация — вопрос к бухгалтеру. Ozon отменил баллы
за скидки с 1 декабря 2026, значит вопрос касается периода по 30.11.2026
включительно.

Если справочник типов недоступен (например 429 — наблюдался в одной из
реализаций именно на этом методе), удержания уходят в «прочие расходы», и об
этом прямо написано в заметке дня. Молча это не происходит.

### Разнесение удержаний по колонкам

Номера `type_id` нигде не опубликованы и, судя по истории этого API, не вечны.
Робот не держит их таблицу, а читает названия из справочника и разбирает по
словам: баллы → отдельно, реклама/продвижение → `ads`, логистика/доставка →
`logistics`, комиссия/эквайринг → `commission`, остальное и неопознанное →
`otherExpenses` с перечислением `type_id` в заметке. На УСН 6% это на налог не
влияет (считается только выручка), но на УСН 15% и ОСНО сумма расходов в базу
входит, поэтому неопознанные типы названы поимённо, а не спрятаны.

### Почему падение, а не ноль

Это тот же приём, что уже применён к коннектору Точка Банка. Молчаливый ноль в
налоговом приложении хуже падения: владелец решит, что продаж не было. Робот
падает с перечислением фактических полей, если: нет массива `accruals`; нет
`accrued_category`; вложенное поле пришло не массивом; у удержания нет
`accrued`; путь до выручки не задан или не нашёлся. Пустой массив `accruals`
при правильной форме ответа — законный ответ (продаж действительно не было), и
тогда возвращается пустой список без нулевых строк за каждый день.

**Честная оговорка:** законно пустой период и кабинет без продаж робот
различить не может. Проверяется формой ответа, а не наличием данных.

### Сопутствующее

- `server/index.mjs`: у Ozon в `SOURCE_MODE` теперь `complete: false` и
  предупреждение про переход на начисления — интерфейс показывает его
  жёлтой плашкой после синхронизации. Снять, когда поле выручки подтвердится.
- `docs/API_KEYS.md`: раздел Ozon переписан — новый метод, один день за
  запрос, минуты на год, и прямо сказано, что первый запуск может закончиться
  ошибкой со списком полей, который нужно передать разработчику. Роль ключа не
  изменилась: Admin read only.

### Проверено на этой ветке

`npx tsc -b --noEmit`, `npm run lint`, `npm run format:check`,
`npm test` (107/107), `npm run build` — всё зелёное.
`python3 tools/project_resume.py` → `RESUME_VERDICT=PASS`,
`python3 tools/project_ready_guard.py` → `PROJECT_READY_VERDICT=PASS` (10/10).

Живым запросом не проверено ничего: ключа нет и не будет.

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

Владелец нажимает в разделе «Подключения API» по кабинету Ozon сначала
**«Проверить»**, потом **«Синхронизировать»** за один день, в котором точно
были продажи.

- «Проверить» отвечает на вопрос, жив ли новый метод и принят ли ключ. Ожидаемо
  зелёное. Если снова 404 — Ozon поменял адреса ещё раз, и об этом скажет текст
  ошибки.
- «Синхронизировать» ожидаемо **упадёт** с текстом, который перечисляет
  фактические поля ответа Ozon. Этот список надо скопировать и передать
  разработчику: по нему определяется поле с ценой покупателя, заполняется
  `OZON_REVENUE_PATH`, и коннектор начинает работать. Берите один день, а не
  год: метод отдаёт день за запрос, и год — это минуты ожидания.

Затем, прежним пунктом: владелец выпускает ключи по `docs/API_KEYS.md` и чинит
сертификат по п. 5.6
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
