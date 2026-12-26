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
/*
 * 8 сентября 2026 года Ozon отключил POST /v3/finance/transaction/list и
 * /v3/finance/transaction/totals, на которых был построен прежний коннектор.
 * Проверено живым запросом с настоящего ключа владельца (роль Admin read only):
 * адрес отвечает «HTTP 404: 404 page not found». Не 401 и не 403 — значит дело
 * не в правах ключа, метода просто больше нет.
 *
 * Замена — методы начислений:
 *   POST /v1/finance/accrual/by-day   — начисления за ОДИН день (основной)
 *   POST /v1/finance/accrual/types    — справочник типов начислений
 *   POST /v1/finance/accrual/postings — начисления по отправлениям (не нужен:
 *                                       налог считается по дням, не по заказам)
 *
 * ОТКУДА ВЗЯТЫ АДРЕСА И ИМЕНА ПОЛЕЙ. Не из документации: docs.ozon.ru отбивает
 * автоматические запросы бесконечным редиректом, прочитать её из среды сборки
 * нельзя. Взято из двух независимых работающих реализаций, которые вызывают эти
 * методы в бою, и совпадающих между собой:
 *   - DeviceIngineering/ozon-mcp-server, ozon_mcp/client.py (разбор ответа);
 *   - madex1/ozon-seller-mcp, server.py (тело запроса).
 * Подтверждено обоими: тело {"date": "YYYY-MM-DD"}, пагинация по last_id,
 * ответ {"accruals": [...], "last_id": "..."}, внутри начисления total_amount
 * (объект {"amount": "-21.75", "currency": "RUB"}), accrued_category со
 * значениями ITEM/POSTING/NON_ITEM, удержания в posting.products[].delivery
 * .services[] и item_fees.fees[].fees[] с полями type_id и accrued, справочник
 * типов в accrual_types[] с полями id/description/name.
 *
 * НЕ подтверждено ничем: имя поля с ценой, которую заплатил покупатель. Ни в
 * одной из реализаций оно не читается. Поэтому робот его не угадывает — см.
 * OZON_REVENUE_PATH ниже.
 */

const OZON_BASE = 'https://api-seller.ozon.ru'
const OZON_BY_DAY = '/v1/finance/accrual/by-day'
const OZON_TYPES = '/v1/finance/accrual/types'

/** Метод отдаёт один день за запрос, поэтому год — это 365 запросов. */
const OZON_MAX_DAYS = 400
const OZON_MAX_PAGES_PER_DAY = 50
/** Пауза между запросами. Столько же робот выдерживает на Wildberries. */
const OZON_PAUSE_MS = 300

/**
 * Путь до суммы, которую заплатил ПОКУПАТЕЛЬ, внутри одного начисления.
 *
 * ПУСТО СОЗНАТЕЛЬНО. Выручка для УСН 6% — это цена покупателя, а НЕ сумма к
 * перечислению: комиссия маркетплейса доход не уменьшает, налог платится со
 * всей цены. Единственное денежное поле начисления, которое удалось
 * подтвердить, это total_amount, и по вторичным источникам оно нетто —
 * цена минус комиссия минус логистика. Подставить его в выручку значит
 * занизить налоговую базу и получить недоимку с пенями. Угадать имя поля с
 * полной ценой тоже нельзя: похожее по названию поле может оказаться ценой из
 * прайса, а не тем, что покупатель фактически заплатил, и тогда ошибка будет
 * молчаливой.
 *
 * Поэтому пока путь не задан, синхронизация падает на первом же начислении и
 * показывает фактические ключи ответа. Это и есть способ узнать имя поля: один
 * запуск на ключе владельца.
 *
 * TODO(ozon-accruals): подтвердить первым живым запуском и вписать сюда путь.
 * Синтаксис: точки для вложенности, `[]` для массива с суммированием, например
 * `posting.products[].price`. Для разовой проверки без пересборки есть
 * переменная окружения OZON_ACCRUAL_REVENUE_PATH.
 */
const OZON_REVENUE_PATH = (process.env.OZON_ACCRUAL_REVENUE_PATH ?? '').trim()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Ozon иногда отдаёт числа обёрнутыми в protobuf-строку: value:"0.420000". */
const OZON_PROTO_NUMBER = /^value:"([^"]*)"$/

/** Деньги приходят как {"amount": "-21.75", "currency": "RUB"} либо числом. */
function ozonNumber(value) {
  if (value === null || value === undefined) return NaN
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const wrapped = value.match(OZON_PROTO_NUMBER)
    return Number(wrapped ? wrapped[1] : value)
  }
  if (typeof value === 'object') return ozonNumber(value.amount ?? value.value)
  return NaN
}

/**
 * Пути до всех скалярных полей объекта — для сообщения об ошибке.
 * Возвращает только имена полей, без значений: в ответе есть названия товаров,
 * и вываливать их в текст ошибки незачем.
 */
function ozonKeyPaths(value, prefix = '', out = [], limit = 80) {
  if (out.length >= limit) return out
  if (Array.isArray(value)) {
    if (value.length > 0) ozonKeyPaths(value[0], `${prefix}[]`, out, limit)
    return out
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (out.length >= limit) break
      ozonKeyPaths(value[key], prefix ? `${prefix}.${key}` : key, out, limit)
    }
    return out
  }
  if (prefix) out.push(prefix)
  return out
}

/** Разыменовывает путь вида `a.b[].c`. Возвращает список найденных значений. */
function ozonResolvePath(root, path) {
  if (!path) return []
  let current = [root]
  for (const segment of path.split('.')) {
    const isArray = segment.endsWith('[]')
    const key = isArray ? segment.slice(0, -2) : segment
    const next = []
    for (const node of current) {
      if (node === null || node === undefined) continue
      const value = key ? node[key] : node
      if (value === null || value === undefined) continue
      if (isArray) {
        if (Array.isArray(value)) next.push(...value)
      } else {
        next.push(value)
      }
    }
    current = next
  }
  return current
}

/*
 * Разнесение удержаний по колонкам приложения. Номера type_id Ozon нигде не
 * опубликованы и, судя по истории этого API, не вечны, поэтому робот не держит
 * их таблицу, а читает названия из справочника /v1/finance/accrual/types и
 * разбирает их по словам. Порядок правил важен: «баллы» проверяются первыми,
 * иначе «баллы за скидки» уехали бы в рекламу или в комиссию.
 */
const OZON_TYPE_RULES = [
  { bucket: 'points', pattern: /балл|бонус/i },
  { bucket: 'ads', pattern: /реклам|продвижен|трафарет|баннер|буст|показ/i },
  { bucket: 'logistics', pattern: /логист|достав|отправлен|перевозк|магистрал|мил/i },
  { bucket: 'commission', pattern: /комисс|эквайринг/i },
]

function ozonFeeBucket(typeName) {
  const name = String(typeName ?? '')
  if (!name) return 'unknown'
  for (const rule of OZON_TYPE_RULES) if (rule.pattern.test(name)) return rule.bucket
  return 'otherExpenses'
}

/**
 * Справочник типов начислений: id → человеческое название.
 * Падает, если ответ не того формата, которого ждём.
 */
export function ozonAccrualTypeMap(data) {
  const list = data?.accrual_types ?? data?.result?.accrual_types
  if (!Array.isArray(list)) {
    throw new Error(
      'Справочник типов начислений Ozon пришёл без массива accrual_types. ' +
        `Фактические ключи ответа: ${Object.keys(data ?? {}).join(', ') || '(ответ пуст)'}. ` +
        'Сообщите об этом — нужно поправить соответствие полей.',
    )
  }
  const names = new Map()
  for (const entry of list) {
    const id = entry?.id ?? entry?.type_id
    if (id === null || id === undefined) continue
    names.set(String(id), String(entry?.description || entry?.name || ''))
  }
  return names
}

/** Список начислений из ответа by-day. Пустой список — законно, отсутствующий — нет. */
export function ozonAccrualList(data, day) {
  const accruals = data?.accruals ?? data?.result?.accruals
  if (!Array.isArray(accruals)) {
    throw new Error(
      `Ozon вернул ответ за ${day} без массива accruals. ` +
        `Фактические ключи ответа: ${Object.keys(data ?? {}).join(', ') || '(ответ пуст)'}. ` +
        'Робот не подставляет ноль вместо непонятного ответа: ноль читался бы как ' +
        '«продаж не было», а это неправда.',
    )
  }
  return accruals
}

/**
 * Считает итоги одного дня по списку начислений.
 *
 * Возвращает пять колонок приложения плюс отдельное поле points — баллы.
 * Баллы НЕ попадают ни в выручку, ни в расходы: ФНС не считает баллы продавца
 * доходом, а куда их отнести — вопрос к бухгалтеру, а не к калькулятору.
 */
export function ozonAccrualDayTotals(accruals, options = {}) {
  const { typeNames = new Map(), revenuePath = OZON_REVENUE_PATH } = options
  const totals = { revenue: 0, commission: 0, logistics: 0, ads: 0, otherExpenses: 0, points: 0 }
  const unknownTypeIds = new Set()
  let accrualsWithoutFees = 0

  for (const [index, accrual] of accruals.entries()) {
    const position = index + 1
    if (!accrual || typeof accrual !== 'object' || Array.isArray(accrual)) {
      throw new Error(
        `Начисление Ozon №${position} — не объект, а ${Array.isArray(accrual) ? 'массив' : typeof accrual}. ` +
          'Формат ответа не тот, которого ждёт робот.',
      )
    }
    const keys = () => ozonKeyPaths(accrual).join(', ') || '(полей нет)'

    const category = String(accrual.accrued_category ?? '')
    if (!category) {
      throw new Error(
        `В начислении Ozon №${position} нет поля accrued_category, по которому робот ` +
          `отличает продажу от услуги. Фактические поля ответа: ${keys()}. ` +
          'Сообщите этот список — нужно поправить соответствие полей.',
      )
    }

    // --- выручка: только цена покупателя, см. OZON_REVENUE_PATH ---
    if (category === 'ITEM') {
      if (!revenuePath) {
        throw new Error(
          'Робот не знает, в каком поле ответа Ozon лежит цена, которую заплатил ' +
            'покупатель. Выручка для УСН 6% — это именно она, а не сумма к ' +
            'перечислению: комиссия маркетплейса налог не уменьшает. Подставить ' +
            'наугад нельзя — ошибка была бы молчаливой и в минус владельцу. ' +
            `Фактические поля начисления: ${keys()}. ` +
            'Пришлите этот список — по нему поле определяется за минуту, после ' +
            'чего синхронизация заработает.',
        )
      }
      const found = ozonResolvePath(accrual, revenuePath)
      const amount = found.reduce((sum, leaf) => sum + ozonNumber(leaf), 0)
      if (found.length === 0 || !Number.isFinite(amount)) {
        throw new Error(
          `В начислении Ozon №${position} не нашлась выручка по пути «${revenuePath}». ` +
            `Фактические поля начисления: ${keys()}. ` +
            'Робот не записывает ноль вместо непонятной суммы.',
        )
      }
      totals.revenue += amount
    }

    // --- удержания ---
    const list = (value, path) => {
      if (value === null || value === undefined) return []
      if (Array.isArray(value)) return value
      throw new Error(
        `В начислении Ozon №${position} поле ${path} пришло не массивом, а ${typeof value}. ` +
          `Фактические поля начисления: ${keys()}. Формат ответа не тот, которого ждёт робот.`,
      )
    }

    const fees = []
    for (const product of list(accrual.posting?.products, 'posting.products')) {
      for (const service of list(
        product?.delivery?.services,
        'posting.products[].delivery.services',
      ))
        fees.push(service)
    }
    for (const entry of list(accrual.item_fees?.fees, 'item_fees.fees')) {
      for (const fee of list(entry?.fees, 'item_fees.fees[].fees')) fees.push(fee)
    }

    if (fees.length === 0) {
      // Начисление без детализации: услуга, у которой есть только итог.
      // У продажи итог нетто, поэтому в расходы его брать нельзя — он уже
      // уменьшен на те же комиссии, которые робот считает отдельно.
      const total = ozonNumber(accrual.total_amount)
      if (category !== 'ITEM' && Number.isFinite(total) && total < 0) {
        totals.otherExpenses += total
        accrualsWithoutFees += 1
      }
      continue
    }

    for (const fee of fees) {
      const amount = ozonNumber(fee?.accrued)
      if (!Number.isFinite(amount)) {
        throw new Error(
          `В начислении Ozon №${position} у удержания нет суммы в поле accrued. ` +
            `Фактические поля удержания: ${ozonKeyPaths(fee).join(', ') || '(полей нет)'}. ` +
            'Робот не записывает ноль вместо непонятной суммы.',
        )
      }
      const bucket = ozonFeeBucket(typeNames.get(String(fee?.type_id)))
      if (bucket === 'unknown') {
        unknownTypeIds.add(String(fee?.type_id))
        totals.otherExpenses += amount
      } else {
        totals[bucket] += amount
      }
    }
  }

  return { totals, unknownTypeIds, accrualsWithoutFees }
}

async function ozonRequest(path, { headers, body, attempts = 3 }) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await apiFetch(`${OZON_BASE}${path}`, { method: 'POST', headers, body })
    } catch (error) {
      if (error.status === 429 && attempt < attempts) {
        const wait = Math.min(Math.max(error.retryAfter || 5, 1), 60)
        await sleep(wait * 1000)
        continue
      }
      throw ozonExplain(error, path)
    }
  }
}

/** Превращает голый HTTP-код в понятную владельцу причину. */
function ozonExplain(error, path) {
  if (error.status === 404) {
    return new Error(
      `Ozon не знает метода ${path} (HTTP 404). Так выглядит именно отключённый ` +
        'метод, а не отказ в доступе — ключ здесь ни при чём. Значит Ozon снова ' +
        'поменял адреса и роботу нужна новая версия.',
    )
  }
  if (error.status === 401 || error.status === 403) {
    return new Error(
      `Ozon не принял ключ (HTTP ${error.status}). Проверьте Client-Id и API-ключ: ` +
        `нужна роль «Admin read only». Ответ Ozon: ${error.message}`,
    )
  }
  return error
}

const ozonHeaders = ({ clientId, apiKey }) => ({
  'Client-Id': String(clientId ?? ''),
  'Api-Key': String(apiKey ?? ''),
  'Content-Type': 'application/json',
})

async function ozonSync({ clientId, apiKey, dateFrom, dateTo, revenuePath = OZON_REVENUE_PATH }) {
  const headers = ozonHeaders({ clientId, apiKey })
  const start = Date.parse(`${dateFrom}T00:00:00Z`)
  const end = Date.parse(`${dateTo}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error(`Некорректный период: ${dateFrom} — ${dateTo}`)
  }
  if (end < start) throw new Error('Дата начала периода позже даты конца')
  const dayCount = Math.round((end - start) / DAY) + 1
  if (dayCount > OZON_MAX_DAYS) {
    throw new Error(
      `Метод начислений Ozon отдаёт один день за запрос, то есть ${dayCount} дней — ` +
        `это ${dayCount} запросов подряд. Запросите период не длиннее ${OZON_MAX_DAYS} дней.`,
    )
  }

  // Справочник типов нужен, чтобы разнести удержания по колонкам. Без него
  // синхронизация не останавливается: выручка от него не зависит, а удержания
  // уйдут в «прочие расходы» — но об этом будет сказано в заметке, не молча.
  let typeNames = new Map()
  let typesError = null
  try {
    typeNames = ozonAccrualTypeMap(await ozonRequest(OZON_TYPES, { headers, body: {} }))
  } catch (error) {
    typesError = String(error.message ?? error)
  }

  const bucket = new DayBucket()
  const pointsByDay = new Map()
  const unknownTypeIds = new Set()
  let accrualsWithoutFees = 0

  for (let index = 0; index < dayCount; index++) {
    const day = new Date(start + index * DAY).toISOString().slice(0, 10)
    let lastId = ''
    for (let page = 0; page < OZON_MAX_PAGES_PER_DAY; page++) {
      const body = { date: day, ...(lastId ? { last_id: lastId } : {}) }
      const data = await ozonRequest(OZON_BY_DAY, { headers, body })
      const accruals = ozonAccrualList(data, day)
      // День без начислений не заводит строку: иначе год превратился бы в 365
      // нулевых операций, и приложение решило бы, что данные есть, а выручки нет.
      if (accruals.length === 0) break
      const parsed = ozonAccrualDayTotals(accruals, { typeNames, revenuePath })
      bucket.add(day, parsed.totals)
      if (parsed.totals.points) {
        pointsByDay.set(day, (pointsByDay.get(day) ?? 0) + parsed.totals.points)
      }
      for (const id of parsed.unknownTypeIds) unknownTypeIds.add(id)
      accrualsWithoutFees += parsed.accrualsWithoutFees

      lastId = String(data?.last_id ?? data?.result?.last_id ?? '')
      if (!lastId) break
      await sleep(OZON_PAUSE_MS)
    }
    if (index < dayCount - 1) await sleep(OZON_PAUSE_MS)
  }

  const warnings = []
  if (typesError) {
    warnings.push(
      `справочник типов начислений недоступен (${typesError.slice(0, 120)}) — удержания в «прочих»`,
    )
  }
  if (unknownTypeIds.size > 0) {
    warnings.push(
      `неопознанные типы начислений ${[...unknownTypeIds].join(', ')} — отнесены к «прочим»`,
    )
  }
  if (accrualsWithoutFees > 0) {
    warnings.push(`начислений без детализации: ${accrualsWithoutFees} — отнесены к «прочим»`)
  }
  const suffix = warnings.length > 0 ? `; ${warnings.join('; ')}` : ''

  return bucket.toArray('API: ozon').map((op) => {
    const points = Math.round((pointsByDay.get(op.date) ?? 0) * 100) / 100
    if (!points) return suffix ? { ...op, note: `${op.note}${suffix}` } : op
    // Баллы вынесены отдельным полем и не входят ни в одну сумму выше.
    // Ozon отменил баллы за скидки с 1 декабря 2026, так что это про период
    // по 30.11.2026 включительно.
    return {
      ...op,
      pointsForDiscounts: points,
      note:
        `${op.note}${suffix}; баллы за скидки и бонусы: ${points} — не отнесены ` +
        'ни к выручке, ни к расходам, решение за бухгалтером',
    }
  })
}

/**
 * Самый дешёвый метод из новых: справочник типов. Без даты, без пагинации,
 * ответ маленький. Его задача — отличить «ключ не тот» (401/403) от «метода
 * нет» (404).
 */
async function ozonTest({ clientId, apiKey }) {
  try {
    const data = await ozonRequest(OZON_TYPES, {
      headers: ozonHeaders({ clientId, apiKey }),
      body: {},
    })
    return { accrualTypes: ozonAccrualTypeMap(data).size }
  } catch (error) {
    // 429 означает, что и адрес живой, и ключ приняли: до лимита частоты
    // запрос дошёл через авторизацию.
    if (error.status === 429) return { accrualTypes: null, throttled: true }
    throw error
  }
}

/* ========================== WILDBERRIES =========================== */
/* Основной: GET /api/v5/supplier/reportDetailByPeriod (детальный отчёт).
   Резервный: GET /api/v1/supplier/sales — если отчёт недоступен по тарифу (429). */

async function wbSync({ apiKey, dateFrom, dateTo }) {
  try {
    return await wbSyncByReport({ apiKey, dateFrom, dateTo })
  } catch (e) {
    if (e.status !== 429) throw e
    console.warn('WB reportDetailByPeriod недоступен (429), переключаюсь на /supplier/sales')
    return wbSyncBySales({ apiKey, dateFrom, dateTo })
  }
}

async function wbSyncByReport({ apiKey, dateFrom, dateTo }) {
  const headers = { Authorization: apiKey }
  const bucket = new DayBucket()
  // WB отдаёт максимум ~30 дней за запрос — идём окнами
  for (
    let from = new Date(dateFrom);
    from <= new Date(dateTo);
    from = new Date(from.getTime() + 29 * DAY)
  ) {
    const to = new Date(Math.min(from.getTime() + 29 * DAY, new Date(dateTo).getTime()))
    const fmt = (d) => d.toISOString().slice(0, 19)
    let rrdid = 0
    for (;;) {
      const url =
        `https://statistics-api.wildberries.ru/api/v5/supplier/reportDetailByPeriod` +
        `?dateFrom=${fmt(from)}&dateTo=${fmt(to)}&rrdid=${rrdid}&limit=100000`
      // WB жёстко ограничивает частоту — при 429 ждём и повторяем
      let rows
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          rows = await apiFetch(url, { headers })
          break
        } catch (e) {
          if (e.status === 429 && attempt < 1 && (e.retryAfter ?? 9999) <= 90) {
            await new Promise((r) => setTimeout(r, (e.retryAfter || 20) * 1000))
            continue
          }
          throw e
        }
      }
      if (!Array.isArray(rows) || rows.length === 0) break
      for (const r of rows) {
        const oper = r.supplier_oper_name
        const isSale = oper === 'Продажа'
        const isReturn = oper === 'Возврат'
        bucket.add(r.rr_dt, {
          revenue: isSale
            ? (r.retail_amount ?? r.ppvz_for_pay ?? 0)
            : isReturn
              ? -(r.retail_amount ?? r.ppvz_for_pay ?? 0)
              : 0,
          commission: r.ppvz_sales_commission ?? 0,
          logistics: (r.delivery_rub ?? 0) + (r.rebill_logistic_cost ?? 0),
          otherExpenses:
            (r.storage_fee ?? 0) + (r.penalty ?? 0) + (r.deduction ?? 0) + (r.acceptance ?? 0),
        })
        rrdid = r.rrd_id
      }
      if (rows.length < 100000) break
      await new Promise((r) => setTimeout(r, 300)) // бережём лимиты WB
    }
  }
  return bucket.toArray('API: wb')
}

/** Резерв: продажи/возвраты. Комиссия считается приближённо: finishedPrice − forPay. */
async function wbSyncBySales({ apiKey, dateFrom, dateTo }) {
  const headers = { Authorization: apiKey }
  const bucket = new DayBucket()
  const rows = await apiFetch(
    `https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=${dateFrom}T00:00:00&flag=0`,
    { headers, timeoutMs: 120000 },
  )
  for (const r of Array.isArray(rows) ? rows : []) {
    const day = toDay(r.date)
    if (!day || day < dateFrom || day > dateTo) continue
    const revenue = r.finishedPrice ?? r.priceWithDisc ?? 0
    const commission = Math.max(0, revenue - (r.forPay ?? 0))
    if (String(r.saleID ?? '').startsWith('R')) bucket.add(day, { revenue: -revenue })
    else bucket.add(day, { revenue, commission })
  }
  const ops = bucket.toArray('API: wb (упрощённо)')
  return ops
}

async function wbTest({ apiKey }) {
  await apiFetch('https://statistics-api.wildberries.ru/ping', {
    headers: { Authorization: apiKey },
  })
  return true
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
