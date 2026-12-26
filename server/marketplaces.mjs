/**
 * Read-only коннекторы к API маркетплейсов.
 * Все методы ТОЛЬКО читают данные (GET или POST-запросы выборки).
 * Ни один метод не создаёт, не изменяет и не удаляет данные в кабинетах.
 */

const DAY = 24 * 60 * 60 * 1000

const toDay = (v) => {
  if (!v) return null
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})/)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return null
}

/** Агрегатор по дням */
class DayBucket {
  constructor() {
    this.days = new Map()
  }
  add(date, { revenue = 0, commission = 0, logistics = 0, ads = 0, otherExpenses = 0 }) {
    const day = toDay(date)
    if (!day) return
    const d = this.days.get(day) ?? {
      revenue: 0,
      commission: 0,
      logistics: 0,
      ads: 0,
      otherExpenses: 0,
    }
    d.revenue += revenue
    d.commission += commission
    d.logistics += logistics
    d.ads += ads
    d.otherExpenses += otherExpenses
    this.days.set(day, d)
  }
  toArray(notePrefix) {
    return [...this.days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, d]) => ({
        date,
        revenue: Math.round(d.revenue * 100) / 100,
        commission: Math.round(Math.abs(d.commission) * 100) / 100,
        logistics: Math.round(Math.abs(d.logistics) * 100) / 100,
        ads: Math.round(Math.abs(d.ads) * 100) / 100,
        otherExpenses: Math.round(Math.abs(d.otherExpenses) * 100) / 100,
        note: notePrefix,
      }))
  }
}

async function apiFetch(url, { method = 'GET', headers = {}, body, timeoutMs = 60000 } = {}) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    const text = await res.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    if (!res.ok) {
      const msg = json?.message || json?.error || json?.errors?.[0]?.message || text.slice(0, 300)
      const err = new Error(`HTTP ${res.status}: ${msg}`)
      err.status = res.status
      err.retryAfter = Number(
        res.headers.get('x-ratelimit-retry-after') ?? res.headers.get('retry-after') ?? 0,
      )
      throw err
    }
    return json
  } finally {
    clearTimeout(t)
  }
}

/* ============================== OZON ============================== */
/* POST /v3/finance/transaction/list — финансовые операции (чтение)  */

async function ozonSync({ clientId, apiKey, dateFrom, dateTo }) {
  const headers = { 'Client-Id': clientId, 'Api-Key': apiKey, 'Content-Type': 'application/json' }
  const bucket = new DayBucket()
  // Ozon отдаёт максимум 1 месяц за запрос — идём помесячно
  const start = new Date(`${dateFrom}T00:00:00Z`)
  const end = new Date(`${dateTo}T00:00:00Z`)
  for (
    let cur = new Date(start);
    cur <= end;
    cur = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1))
  ) {
    const from = cur > start ? cur : start
    const monthEnd = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 0))
    const to = monthEnd < end ? monthEnd : end
    const iso = (d, t) => `${d.toISOString().slice(0, 10)}T${t}`
    let page = 1
    let pageCount = 1
    while (page <= pageCount && page <= 20) {
      const data = await apiFetch('https://api-seller.ozon.ru/v3/finance/transaction/list', {
        method: 'POST',
        headers,
        body: {
          filter: {
            date: { from: iso(from, '00:00:00.000Z'), to: iso(to, '23:59:59.999Z') },
            operation_type: [],
            posting_number: '',
            transaction_type: 'all',
          },
          page,
          page_size: 1000,
        },
      })
      const result = data?.result ?? {}
      pageCount = result.page_count ?? 1
      for (const op of result.operations ?? []) {
        const services = (op.services ?? []).reduce((a, s) => a + (s.price ?? 0), 0)
        bucket.add(op.operation_date, {
          revenue: op.accruals_for_sale ?? 0,
          commission: op.sale_commission ?? 0,
          logistics: (op.delivery_charge ?? 0) + (op.return_delivery_charge ?? 0),
          otherExpenses: services,
        })
      }
      page++
    }
  }
  return bucket.toArray('API: ozon')
}

async function ozonTest({ clientId, apiKey }) {
  const today = new Date().toISOString().slice(0, 10)
  await apiFetch('https://api-seller.ozon.ru/v3/finance/transaction/list', {
    method: 'POST',
    headers: { 'Client-Id': clientId, 'Api-Key': apiKey, 'Content-Type': 'application/json' },
    body: {
      filter: {
        date: { from: `${today}T00:00:00.000Z`, to: `${today}T23:59:59.999Z` },
        operation_type: [],
        posting_number: '',
        transaction_type: 'all',
      },
      page: 1,
      page_size: 1,
    },
  })
  return true
}

/* ========================== WILDBERRIES =========================== */
/* Детализация отчёта о реализации переехала из категории «Статистика»
   в категорию «Финансы»:

     было:  GET  https://statistics-api.wildberries.ru/api/v5/supplier/reportDetailByPeriod
     стало: POST https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed

   Старый путь отвечает `404 path not found` с `origin: ag-statistics`:
   шлюз статистики жив, но метода на нём больше нет.

   Что изменилось в ответе:
   - поля переименованы в camelCase (`rr_dt` → `rrDate`,
     `supplier_oper_name` → `sellerOperName`, `ppvz_for_pay` → `forPay`,
     `delivery_rub` → `deliveryService`, `storage_fee` → `paidStorage`,
     `acceptance` → `paidAcceptance`);
   - денежные поля приходят СТРОКАМИ ("1249.5"), а не числами;
   - параметры ушли из query-строки в тело JSON-запроса;
   - конец выгрузки — ответ `204`, а не пустой массив;
   - нужен токен с категорией «Финансы». Токена категории «Статистика»
     для этого метода НЕ хватает.

   Разбор намеренно строгий: если WB пришлёт неизвестный формат, функции
   падают с перечислением реальных ключей ответа. Тихий ноль в налоговом
   приложении хуже падения — владелец решит, что продаж не было. */

const WB_REPORT_URL = 'https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed'
const WB_SALES_URL = 'https://statistics-api.wildberries.ru/api/v1/supplier/sales'

/** Отчёт отдаётся не чаще одного запроса в минуту на кабинет. */
const WB_REPORT_COOLDOWN_MS = 61_000
/** Размер страницы выгрузки (значение WB по умолчанию). */
const WB_REPORT_PAGE_LIMIT = 100000
/** Страхует от бесконечной выгрузки: 6 страниц по 100 000 строк. */
const WB_REPORT_MAX_PAGES = 6

const wbSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Деньги в финансовом API WB приходят строками. Возвращает число или null —
 * null означает «разобрать не удалось», и вызывающий код обязан это заметить,
 * а не подставить ноль.
 */
const wbMoney = (value) => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = value.replace(/[\s\u00a0]/g, '').replace(',', '.')
  if (!/^[+-]?\d+(\.\d+)?$/.test(normalized)) return null
  return Number(normalized)
}

/** Первое из полей, которое реально присутствует в строке (camelCase или старое snake_case). */
const wbPick = (row, keys) => {
  for (const key of keys) {
    const value = row?.[key]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

const wbRowError = (row, position, what) =>
  `Строка №${position + 1} отчёта WB о реализации разобрана не полностью: ${what}. ` +
  `Ключи ответа: ${Object.keys(row ?? {}).join(', ') || '(их нет)'}. ` +
  'Сообщите об этом — нужно поправить соответствие полей.'

/** Сумма необязательных денежных полей. Непонятное значение — ошибка, а не ноль. */
const wbSumMoney = (row, groups, position, label) => {
  let total = 0
  for (const keys of groups) {
    const raw = wbPick(row, keys)
    if (raw === undefined) continue
    const parsed = wbMoney(raw)
    if (parsed === null) {
      throw new Error(wbRowError(row, position, `поле ${keys[0]} (${label}) не похоже на число`))
    }
    total += parsed
  }
  return total
}

/** Обоснования для оплаты, которые формируют выручку (продажи) и её уменьшение (возвраты). */
const WB_SALE_OPERS = new Set(['продажа', 'корректная продажа'])
const WB_RETURN_OPERS = new Set(['возврат', 'корректный возврат', 'сторно продаж'])
/** Обоснования без выручки, которые мы узнаём в лицо: их отсутствие продаж — норма. */
const WB_SERVICE_OPERS = new Set([
  'логистика',
  'логистика сторно',
  'штрафы',
  'штраф',
  'хранение',
  'удержание',
  'удержания',
  'платная приёмка',
  'платная приемка',
  'корректировка логистики',
  'оплата брака',
  'оплата потерянного товара',
  'компенсация подмен',
  'компенсация ущерба',
  'возмещение издержек по перевозке',
  'сторно возвратов',
  'авансовая оплата за товар без движения',
  'частичная компенсация брака',
  'корректировка эквайринга',
  'прочие удержания',
])

/**
 * Превращает строки отчёта WB в дневные записи для DayBucket.
 *
 * Выручка для УСН 6% — то, что заплатил покупатель (`retailAmount`),
 * а не сумма к перечислению (`forPay`). Комиссия маркетплейса доход
 * на УСН не уменьшает, поэтому подмены `retailAmount → forPay` здесь нет:
 * она занижала бы налоговую базу ровно на комиссию.
 *
 * @param {unknown} rows строки ответа WB
 * @param {number} offset номер первой строки в общей выгрузке (для сообщений об ошибке)
 * @returns {{date: string, revenue: number, commission: number, logistics: number, otherExpenses: number}[]}
 */
export function wbReportRowsToEntries(rows, offset = 0) {
  if (!Array.isArray(rows)) {
    throw new Error(
      'WB вернул не список строк отчёта о реализации, а ' +
        (rows === null
          ? 'пустой ответ'
          : `${typeof rows}: ${JSON.stringify(rows)?.slice(0, 300)}`) +
        '. Формат ответа изменился — синхронизация остановлена, чтобы не показать нулевую выручку.',
    )
  }

  const entries = []
  const unknownOpers = new Set()
  let revenueRows = 0

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const position = offset + i
    if (!row || typeof row !== 'object') {
      throw new Error(`Строка №${position + 1} отчёта WB не является объектом: ${String(row)}.`)
    }

    const date = toDay(wbPick(row, ['rrDate', 'rr_dt']))
    if (!date) {
      throw new Error(wbRowError(row, position, 'нет даты операции (rrDate)'))
    }

    const operRaw = wbPick(row, ['sellerOperName', 'supplier_oper_name'])
    if (operRaw === undefined) {
      throw new Error(wbRowError(row, position, 'нет обоснования для оплаты (sellerOperName)'))
    }
    const oper = String(operRaw).trim().toLowerCase()

    const isSale = WB_SALE_OPERS.has(oper)
    const isReturn = WB_RETURN_OPERS.has(oper)
    if (!isSale && !isReturn && !WB_SERVICE_OPERS.has(oper))
      unknownOpers.add(String(operRaw).trim())

    let revenue = 0
    if (isSale || isReturn) {
      revenueRows += 1
      const retail = wbMoney(wbPick(row, ['retailAmount', 'retail_amount']))
      if (retail === null) {
        throw new Error(
          wbRowError(
            row,
            position,
            `в строке «${String(operRaw).trim()}» нет разбираемой суммы покупателя (retailAmount). ` +
              'Подставлять вместо неё forPay нельзя: это занизило бы выручку на комиссию WB',
          ),
        )
      }
      revenue = isReturn ? -retail : retail
    }

    entries.push({
      date,
      revenue,
      commission: wbSumMoney(
        row,
        [['ppvzSalesCommission', 'ppvz_sales_commission']],
        position,
        'комиссия',
      ),
      logistics: wbSumMoney(
        row,
        [
          ['deliveryService', 'delivery_rub'],
          ['rebillLogisticCost', 'rebill_logistic_cost'],
        ],
        position,
        'логистика',
      ),
      otherExpenses: wbSumMoney(
        row,
        [
          ['paidStorage', 'storage_fee'],
          ['penalty'],
          ['deduction'],
          ['paidAcceptance', 'acceptance'],
        ],
        position,
        'прочие удержания',
      ),
    })
  }

  // Защита от тихого нуля: если WB переименует «Продажу», все строки молча
  // дали бы нулевую выручку. Период совсем без продаж бывает, но тогда в нём
  // не должно быть незнакомых обоснований для оплаты.
  if (rows.length > 0 && revenueRows === 0 && unknownOpers.size > 0) {
    throw new Error(
      `В отчёте WB (${rows.length} строк) нет ни одной продажи или возврата, ` +
        `зато есть незнакомые обоснования для оплаты: ${[...unknownOpers].join(', ')}. ` +
        'Похоже, WB переименовал операции. Синхронизация остановлена, чтобы не показать нулевую выручку.',
    )
  }

  return entries
}

/** Разворачивает ошибку WB в текст, по которому владелец поймёт, что делать. */
const wbExplainReportError = (error) => {
  if (error?.status === 401 || error?.status === 403) {
    return new Error(
      'WB не принял токен для отчёта о реализации. Этот отчёт переехал в категорию «Финансы», ' +
        'и токена категории «Статистика» для него не хватает. В кабинете WB: Настройки → Доступ к API → ' +
        'создать токен с категорией «Финансы» (уровень «Только чтение») и вставить его сюда. ' +
        `Ответ WB: ${error.message}`,
    )
  }
  if (error?.status === 404) {
    return new Error(
      `WB отвечает «путь не найден» на ${WB_REPORT_URL}. Две причины, обе требуют действия: ` +
        'либо у токена нет категории «Финансы» (перевыпустите токен в кабинете WB), ' +
        'либо WB снова перенёс метод и коннектор нужно обновить. ' +
        'Приблизительный резерв по /supplier/sales намеренно не включается автоматически: ' +
        'он считает комиссию оценочно и хранит данные только 90 дней. ' +
        `Ответ WB: ${error.message}`,
    )
  }
  if (error?.status === 429) {
    return new Error(
      'WB отдаёт отчёт о реализации не чаще одного запроса в минуту, и лимит сейчас исчерпан. ' +
        'Повторите синхронизацию через минуту. ' +
        `Ответ WB: ${error.message}`,
    )
  }
  return error
}

async function wbSync({ apiKey, dateFrom, dateTo, allowSalesFallback = false }) {
  try {
    return await wbSyncByReport({ apiKey, dateFrom, dateTo })
  } catch (e) {
    // Резерв НЕ включается сам: он считает комиссию приближённо, и подменять
    // им основной отчёт без ведома владельца нельзя. Включается только явно.
    if (!allowSalesFallback) throw wbExplainReportError(e)
    console.warn(
      `WB: отчёт о реализации недоступен (${e?.status ?? '?'}), ` +
        'по явному запросу переключаюсь на приближённый /supplier/sales',
    )
    return wbSyncBySales({ apiKey, dateFrom, dateTo })
  }
}

/**
 * Основной источник: детализация отчёта о реализации (категория «Финансы»).
 * Выгрузка идёт курсором по rrdId, пока WB не ответит `204`.
 */
async function wbSyncByReport({ apiKey, dateFrom, dateTo }) {
  const headers = { Authorization: apiKey, 'Content-Type': 'application/json' }
  const bucket = new DayBucket()
  let rrdId = 0
  let parsedRows = 0

  for (let page = 0; page < WB_REPORT_MAX_PAGES; page++) {
    if (page > 0) await wbSleep(WB_REPORT_COOLDOWN_MS)

    let payload
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        payload = await apiFetch(WB_REPORT_URL, {
          method: 'POST',
          headers,
          body: { dateFrom, dateTo, rrdId, limit: WB_REPORT_PAGE_LIMIT },
          timeoutMs: 120000,
        })
        break
      } catch (e) {
        // Единственный повтор — по лимиту частоты. Остальное наверх как есть.
        if (e.status === 429 && attempt < 1) {
          await wbSleep(Math.max(e.retryAfter || 0, 1) * 1000 || WB_REPORT_COOLDOWN_MS)
          continue
        }
        throw e
      }
    }

    // `204` (конец выгрузки) приходит пустым телом — apiFetch отдаёт null.
    if (payload === null || payload === undefined) break
    const rows = Array.isArray(payload) ? payload : payload?.data
    if (Array.isArray(rows) && rows.length === 0) break

    const entries = wbReportRowsToEntries(rows, parsedRows)
    for (const entry of entries) {
      bucket.add(entry.date, {
        revenue: entry.revenue,
        commission: entry.commission,
        logistics: entry.logistics,
        otherExpenses: entry.otherExpenses,
      })
    }
    parsedRows += entries.length

    // Неполная страница — данные кончились, лишнюю минуту ожидания не тратим.
    if (rows.length < WB_REPORT_PAGE_LIMIT) break

    const lastRow = rows[rows.length - 1]
    const nextRrdId = Number(wbPick(lastRow, ['rrdId', 'rrd_id']))
    if (!Number.isFinite(nextRrdId) || nextRrdId <= rrdId) break
    rrdId = nextRrdId

    if (page === WB_REPORT_MAX_PAGES - 1) {
      throw new Error(
        `Отчёт WB за ${dateFrom}…${dateTo} не поместился в ${WB_REPORT_MAX_PAGES} страниц ` +
          `(${parsedRows} строк). Синхронизируйте период короче — иначе часть выручки потеряется молча.`,
      )
    }
  }

  return bucket.toArray('API: wb')
}

/**
 * Резерв: продажи и возвраты из «Статистики». Комиссия здесь ОЦЕНОЧНАЯ
 * (цена покупателя минус сумма к перечислению), данные хранятся 90 дней.
 * Для отчётности это хуже основного отчёта, поэтому пометка уходит
 * в поле note каждой операции — владелец должен это видеть.
 */
async function wbSyncBySales({ apiKey, dateFrom, dateTo }) {
  const headers = { Authorization: apiKey }
  const bucket = new DayBucket()
  const payload = await apiFetch(`${WB_SALES_URL}?dateFrom=${dateFrom}T00:00:00&flag=0`, {
    headers,
    timeoutMs: 120000,
  })
  if (!Array.isArray(payload)) {
    throw new Error(
      'WB вернул не список продаж, а ' +
        (payload === null
          ? 'пустой ответ'
          : `${typeof payload}: ${JSON.stringify(payload)?.slice(0, 300)}`) +
        '. Формат ответа изменился — синхронизация остановлена.',
    )
  }

  for (let i = 0; i < payload.length; i++) {
    const row = payload[i]
    if (!row || typeof row !== 'object') {
      throw new Error(`Продажа №${i + 1} из ответа WB не является объектом: ${String(row)}.`)
    }
    const day = toDay(row.date)
    if (!day) throw new Error(wbRowError(row, i, 'нет даты продажи (date)'))
    if (day < dateFrom || day > dateTo) continue

    const revenue = wbMoney(row.finishedPrice)
    if (revenue === null) {
      throw new Error(wbRowError(row, i, 'нет разбираемой цены покупателя (finishedPrice)'))
    }
    const forPay = wbMoney(row.forPay)
    if (forPay === null) {
      throw new Error(wbRowError(row, i, 'нет разбираемой суммы к перечислению (forPay)'))
    }

    if (
      String(row.saleID ?? '')
        .toUpperCase()
        .startsWith('R')
    ) {
      bucket.add(day, { revenue: -revenue })
    } else {
      bucket.add(day, { revenue, commission: Math.max(0, revenue - forPay) })
    }
  }

  return bucket.toArray(
    'API: wb (РЕЗЕРВ /supplier/sales: комиссия приближённая, не отчёт о реализации)',
  )
}

/**
 * Проверка подключения дёргает ТОТ ЖЕ метод, что и синхронизация.
 * Пинг здесь был вреден: он отвечает всегда, и владелец видел зелёное
 * «Подключено» на мёртвом коннекторе.
 */
async function wbTest({ apiKey }) {
  const day = new Date(Date.now() - DAY).toISOString().slice(0, 10)
  try {
    const payload = await apiFetch(WB_REPORT_URL, {
      method: 'POST',
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: { dateFrom: day, dateTo: day, rrdId: 0, limit: 1 },
      timeoutMs: 60000,
    })
    // Пустой отчёт за один день — нормальный ответ: метод доступен, токен принят.
    if (payload === null || payload === undefined) return true
    const rows = Array.isArray(payload) ? payload : payload?.data
    if (!Array.isArray(rows)) {
      throw new Error(
        'WB принял запрос, но вернул не отчёт о реализации, а ' +
          `${typeof payload}: ${JSON.stringify(payload)?.slice(0, 300)}. ` +
          'Формат ответа изменился — коннектор нужно обновить.',
      )
    }
    return true
  } catch (e) {
    throw wbExplainReportError(e)
  }
}

/* ========================= ЯНДЕКС МАРКЕТ ========================== */
/* POST /v2/campaigns/{id}/stats/orders — статистика заказов (чтение) */

async function yandexSync({ clientId, apiKey, dateFrom, dateTo }) {
  if (!clientId) throw new Error('Укажите CampaignId (идентификатор кабинета)')
  const headers = { 'Api-Key': apiKey, 'Content-Type': 'application/json' }
  const bucket = new DayBucket()
  // Яндекс отдаёт максимум ~30 дней за запрос — идём окнами
  const start = new Date(`${dateFrom}T00:00:00Z`)
  const end = new Date(`${dateTo}T00:00:00Z`)
  for (let from = new Date(start); from <= end; from = new Date(from.getTime() + 30 * DAY)) {
    const to = new Date(Math.min(from.getTime() + 29 * DAY, end.getTime()))
    const fmt = (d) => d.toISOString().slice(0, 10).split('-').reverse().join('-')
    let pageToken
    for (let i = 0; i < 100; i++) {
      const url =
        `https://api.partner.market.yandex.ru/v2/campaigns/${clientId}/stats/orders?limit=200` +
        (pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '')
      const data = await apiFetch(url, {
        method: 'POST',
        headers,
        body: { dateFrom: fmt(from), dateTo: fmt(to) },
      })
      const orders = data?.result?.orders ?? []
      for (const o of orders) {
        // Выручка для налога — цена, которую заплатил покупатель (BUYER)
        const revenue = (o.items ?? []).reduce((a, it) => {
          const p = (it.prices ?? []).find((x) => x.type === 'BUYER') ?? (it.prices ?? [])[0]
          return a + (p?.total ?? (p?.costPerItem ?? 0) * (it.count ?? 1))
        }, 0)
        const commission = (o.commissions ?? []).reduce((a, c) => a + (c.actual ?? 0), 0)
        bucket.add(o.creationDate, { revenue: o.status === 'CANCELLED' ? 0 : revenue, commission })
      }
      pageToken = data?.result?.paging?.nextPageToken
      if (!pageToken) break
    }
  }
  return bucket.toArray('API: yandex')
}

async function yandexTest({ clientId, apiKey }) {
  await apiFetch(`https://api.partner.market.yandex.ru/v2/campaigns/${clientId}`, {
    headers: { 'Api-Key': apiKey },
  })
  return true
}

/* ============================= АВИТО ============================== */
/* OAuth client_credentials → GET /order-management/1/orders (чтение) */

async function avitoGetToken({ clientId, apiKey }) {
  const res = await fetch('https://api.avito.ru/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(apiKey)}`,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.access_token) throw new Error(`Авито OAuth: HTTP ${res.status}`)
  return data.access_token
}

async function avitoSync({ clientId, apiKey, dateFrom, dateTo }) {
  const token = await avitoGetToken({ clientId, apiKey })
  const headers = { Authorization: `Bearer ${token}` }
  const bucket = new DayBucket()
  let offset = 0
  for (let i = 0; i < 50; i++) {
    const data = await apiFetch(
      `https://api.avito.ru/order-management/1/orders?limit=20&offset=${offset}`,
      { headers },
    )
    const orders = data?.orders ?? data?.result?.orders ?? []
    if (orders.length === 0) break
    for (const o of orders) {
      const day = toDay(o.createdAt ?? o.created_at ?? o.date)
      if (!day) continue
      // заказы идут по убыванию даты — дальше периода нет смысла листать
      if (day < dateFrom) {
        offset = Infinity
        break
      }
      if (day > dateTo) continue
      if (o.status === 'canceled') continue
      const revenue =
        Number(o.prices?.price ?? 0) ||
        (o.items ?? []).reduce((a, it) => a + Number(it.prices?.price ?? 0) * (it.count ?? 1), 0)
      const commission =
        Number(o.prices?.commission ?? 0) ||
        (o.items ?? []).reduce((a, it) => a + Number(it.prices?.commission ?? 0), 0)
      bucket.add(day, { revenue, commission })
    }
    if (!Number.isFinite(offset)) break
    if (orders.length < 20) break
    offset += 20
  }
  return bucket.toArray('API: avito')
}

async function avitoTest({ clientId, apiKey }) {
  const token = await avitoGetToken({ clientId, apiKey })
  await apiFetch('https://api.avito.ru/core/v1/accounts/self', {
    headers: { Authorization: `Bearer ${token}` },
  })
  return true
}

/* ============================ РЕЕСТР ============================== */

export const SYNCERS = { ozon: ozonSync, wb: wbSync, yandex: yandexSync, avito: avitoSync }
export const TESTERS = { ozon: ozonTest, wb: wbTest, yandex: yandexTest, avito: avitoTest }
