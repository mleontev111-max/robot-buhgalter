/**
 * Локальный read-only сервер синхронизации Робота-бухгалтера.
 */
import express from 'express'
import cors from 'cors'
import { SYNCERS, TESTERS } from './marketplaces.mjs'
import { BANK_ACCOUNTS, BANK_SYNCERS, BANK_TESTERS } from './banks.mjs'

const app = express()

const defaultOrigins = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://kolyman.ru',
  'https://www.kolyman.ru',
  'https://mleontev111-max.github.io',
]
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : defaultOrigins)
    .map((value) => value.trim())
    .filter(Boolean),
)

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true)
      return callback(new Error(`CORS: origin не разрешён: ${origin}`))
    },
  }),
)
app.use(express.json({ limit: '1mb' }))

const validate = (body) => {
  const { marketplace, clientId = '', apiKey = '', dateFrom, dateTo } = body ?? {}
  if (!SYNCERS[marketplace]) throw new Error(`Неизвестный маркетплейс: ${marketplace}`)
  if (!apiKey) throw new Error('Не передан API-ключ')
  return { marketplace, clientId, apiKey, dateFrom, dateTo }
}

/**
 * `cashBasis` — лучшая дата признания дохода, которую источник вообще умеет
 * отдать (см. CashDateBasis в src/types). Это свойство API, а не настройка:
 * где даты оплаты нет, её неоткуда взять, и об этом надо сказать вслух,
 * а не считать молча по дате отчёта.
 */
const SOURCE_MODE = {
  ozon: {
    sourceMode: 'financial',
    complete: true,
    cashBasis: 'report',
    warning:
      'Ozon в /v3/finance/transaction/list не отдаёт ни дату оплаты покупателем, ни дату выплаты ' +
      'на счёт, поэтому доход по УСН признаётся по дате начисления. На стыке года и кварталов ' +
      'выручка может сдвинуться в соседний период — сверьте декабрь и январь по отчёту кабинета.',
  },
  wb: {
    sourceMode: 'financial',
    complete: true,
    cashBasis: 'sale',
    warning:
      'Доход по УСН признаётся по дате продажи (sale_dt), а не по дате отчёта о реализации. ' +
      'Возвраты остаются на дате отчёта: они уменьшают доходы периода возврата, а не исходной продажи.',
  },
  yandex: {
    sourceMode: 'orders',
    complete: false,
    cashBasis: 'payment',
    warning:
      'Сейчас используется API заказов. Для бухгалтерского контура добавляется комплект финансовых ' +
      'отчётов Яндекс Маркета. Доход по УСН признаётся по дате денежного перевода из payments[]; ' +
      'у заказов в обработке и отменённых до передачи в доставку этот список пуст, и для них ' +
      'остаётся дата создания заказа.',
  },
  avito: {
    sourceMode: 'orders',
    complete: false,
    cashBasis: 'report',
    warning:
      'Полнота финансовых данных зависит от возможностей конкретного кабинета Авито. Данных об ' +
      'оплате API не отдаёт, поэтому доход признаётся по дате заказа.',
  },
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'robot-buhgalter-sync' }))
app.get('/api/capabilities', (_req, res) => res.json({ ok: true, marketplaces: SOURCE_MODE }))

app.post('/api/test', async (req, res) => {
  try {
    const p = validate(req.body)
    await TESTERS[p.marketplace](p)
    res.json({ ok: true, capability: SOURCE_MODE[p.marketplace] })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message ?? e) })
  }
})

app.post('/api/sync', async (req, res) => {
  try {
    const p = validate(req.body)
    if (!p.dateFrom || !p.dateTo) throw new Error('Укажите период dateFrom/dateTo')
    const operations = await SYNCERS[p.marketplace](p)
    const capability = SOURCE_MODE[p.marketplace] ?? { sourceMode: 'fallback', complete: false }
    res.json({
      ok: true,
      operations,
      count: operations.length,
      coverage: {
        dateFrom: p.dateFrom,
        dateTo: p.dateTo,
        operationCount: operations.length,
        ...capability,
      },
    })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message ?? e) })
  }
})

/* ------------------------------- Банки -------------------------------- */

const validateBank = (body) => {
  const { bank, apiKey = '', accountId = '', dateFrom, dateTo } = body ?? {}
  if (!BANK_SYNCERS[bank]) {
    throw new Error(
      `Банк ${bank} не подключается по API. Выгрузите выписку из интернет-банка ` +
        'в формате «1С:Предприятие» и загрузите файл в приложении.',
    )
  }
  if (!apiKey) throw new Error('Не передан токен банка')
  return { bank, apiKey, accountId, dateFrom, dateTo }
}

app.get('/api/bank/capabilities', (_req, res) =>
  res.json({ ok: true, apiBanks: Object.keys(BANK_SYNCERS) }),
)

/** Список счетов — чтобы пользователю не пришлось искать accountId руками. */
app.post('/api/bank/accounts', async (req, res) => {
  try {
    const p = validateBank({ ...req.body, dateFrom: 'x', dateTo: 'x' })
    const accounts = await BANK_ACCOUNTS[p.bank](p)
    res.json({ ok: true, accounts })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message ?? e) })
  }
})

app.post('/api/bank/test', async (req, res) => {
  try {
    const p = validateBank({ ...req.body, dateFrom: 'x', dateTo: 'x' })
    const accounts = await BANK_TESTERS[p.bank](p)
    res.json({ ok: true, accounts })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message ?? e) })
  }
})

/**
 * Отдаёт сырые проводки. Классификацию (выручка / выплата маркетплейса /
 * перевод) делает браузер — там же, где она делается для файла выписки,
 * чтобы правило было ровно одно и его можно было проверить тестами.
 */
app.post('/api/bank/sync', async (req, res) => {
  try {
    const p = validateBank(req.body)
    if (!p.dateFrom || !p.dateTo) throw new Error('Укажите период dateFrom/dateTo')
    const statement = await BANK_SYNCERS[p.bank](p)
    res.json({ ok: true, ...statement, count: statement.rows.length })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message ?? e) })
  }
})

const port = process.env.PORT ?? 8787
// Слушаем только loopback по умолчанию — как и обещает README. У этого сервера
// нет авторизации: ключей он не хранит, но любой, кто до него дотянется,
// заставит его обращаться к API маркетплейсов. При размещении на отдельном
// сервере его публикуют через reverse proxy с TLS, а не прямым портом.
// HOST=0.0.0.0 оставлен как осознанный выбор для случаев, когда это нужно.
const host = process.env.HOST ?? '127.0.0.1'
app.listen(port, host, () =>
  console.log(`Робот-бухгалтер: сервер синхронизации на http://${host}:${port}`),
)
