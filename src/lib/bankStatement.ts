import type { BankId, CashFlowKind, Operation } from '@/types'

/**
 * Разбор банковской выписки в формате «1С:Предприятие»
 * (`1CClientBankExchange`).
 *
 * Этот формат выгружает любой российский банк — Точка, Альфа-Банк,
 * Озон Банк, Сбер, Т-Банк. Поэтому он и выбран: он работает сегодня и
 * одинаково, без заявок на доступ к API и без сертификатов.
 *
 * Робот только читает файл. Никаких платёжных поручений он не создаёт.
 */

export interface StatementDocument {
  /** Номер документа в выписке. */
  number: string
  /** Дата списания/зачисления, YYYY-MM-DD. */
  date: string
  amount: number
  direction: 'in' | 'out'
  payer: string
  payerInn: string
  payerAccount: string
  payee: string
  payeeInn: string
  payeeAccount: string
  purpose: string
  /** Контрагент — противоположная сторона относительно нашего счёта. */
  counterparty: string
  counterpartyInn: string
  /** Как робот классифицировал движение. */
  flow: CashFlowKind
  /** Почему именно так — показывается пользователю. */
  flowReason: string
}

export interface ParsedStatement {
  /** Счёт, по которому выписка. */
  account: string
  bankHint: string
  dateFrom?: string
  dateTo?: string
  openingBalance?: number
  closingBalance?: number
  documents: StatementDocument[]
  /** Строки, которые не удалось разобрать. */
  problems: string[]
}

/**
 * Признаки выплат маркетплейсов. Сопоставление идёт по названию
 * контрагента и назначению платежа, а не по ИНН: ИНН юрлиц меняются и
 * различаются по регионам, и вписывать их наугад значит тихо ошибаться.
 * Пользователь всегда может переопределить классификацию вручную.
 */
const MARKETPLACE_PATTERNS: { source: string; patterns: RegExp[] }[] = [
  {
    source: 'ozon',
    patterns: [/интернет\s*решени/i, /\bozon\b/i, /озон/i],
  },
  {
    source: 'wb',
    patterns: [/вайлдберри/i, /вайлдберис/i, /wildberries/i, /\bwb\b/i],
  },
  {
    source: 'yandex',
    patterns: [/яндекс[\s.]*маркет/i, /yandex[\s.]*market/i, /бета[\s.]*маркет/i],
  },
  {
    source: 'avito',
    patterns: [/авито/i, /\bavito\b/i, /кех\s*еком/i],
  },
]

const BANK_WORDS = /банк|bank|кредитн\w*\s+организац/i
const OWN_TRANSFER_PURPOSE =
  /перевод\s+(собственных|сво[иы]х)\s+средств|между\s+сво[иы]ми\s+счет|пополнение\s+сч[её]та\s+ип/i
const NON_REVENUE_PURPOSE =
  /страхов\w*\s+взнос|налог|пени|штраф\s+за\s+неуплат|возврат\s+(излишне|налог)|выдача\s+кредита|погашение\s+кредита|займ|депозит|эквайринг\w*\s+комисс/i

export interface ClassifyContext {
  /** ИНН самого предпринимателя: переводы «сам себе» — не выручка. */
  ownInn?: string
  /** Счета того же предпринимателя в других банках. */
  ownAccounts?: string[]
}

/**
 * Определяет вид движения денег по одному документу выписки.
 *
 * Главный случай — выплата маркетплейса. Такие деньги уже посчитаны как
 * выручка по отчёту маркетплейса, поэтому в выручку по счёту они входить
 * не должны: иначе одна продажа считается дважды.
 */
export function classifyFlow(
  doc: Pick<
    StatementDocument,
    'direction' | 'counterparty' | 'counterpartyInn' | 'purpose' | 'payerInn' | 'payeeInn'
  >,
  context: ClassifyContext = {},
): { flow: CashFlowKind; reason: string } {
  if (doc.direction === 'out') {
    return { flow: 'expense', reason: 'Списание со счёта' }
  }

  const haystack = `${doc.counterparty} ${doc.purpose}`
  const ownInn = (context.ownInn ?? '').trim()

  if (ownInn && doc.counterpartyInn && doc.counterpartyInn === ownInn) {
    return { flow: 'transfer', reason: 'Перевод между своими счетами (совпадает ИНН)' }
  }
  if (OWN_TRANSFER_PURPOSE.test(doc.purpose)) {
    return { flow: 'transfer', reason: 'Перевод собственных средств' }
  }

  // Выплата маркетплейса: эти деньги уже учтены в выручке по его отчёту.
  const isBankCounterparty = BANK_WORDS.test(doc.counterparty)
  for (const { source, patterns } of MARKETPLACE_PATTERNS) {
    if (!patterns.some((re) => re.test(haystack))) continue
    // «Озон Банк» — это банк, а не маркетплейс: его перевод выплатой не считаем.
    if (isBankCounterparty && !/интернет\s*решени/i.test(haystack)) continue
    return {
      flow: 'marketplace_payout',
      reason: `Выплата маркетплейса (${source}) — уже учтена в выручке по его отчёту`,
    }
  }

  if (NON_REVENUE_PURPOSE.test(doc.purpose)) {
    return { flow: 'other', reason: 'Поступление не от продаж (налоги, взносы, кредиты)' }
  }

  return { flow: 'revenue', reason: 'Поступление от покупателя или заказчика' }
}

const toIsoDate = (value: string): string | null => {
  const s = value.trim()
  let m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})/)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  return null
}

const toAmount = (value: string): number => {
  const n = parseFloat(value.replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : 0
}

/** Разбирает текст файла выписки. Декодирование (UTF-8/CP1251) — на вызывающей стороне. */
export function parseBankStatement(text: string, context: ClassifyContext = {}): ParsedStatement {
  const lines = text.split(/\r?\n/)
  if (!lines.some((line) => line.trim().startsWith('1CClientBankExchange'))) {
    throw new Error(
      'Это не выписка в формате «1С:Предприятие». В интернет-банке выберите ' +
        'выгрузку для 1С — получится файл .txt, начинающийся с 1CClientBankExchange.',
    )
  }

  const result: ParsedStatement = {
    account: '',
    bankHint: '',
    documents: [],
    problems: [],
  }

  let current: Record<string, string> | null = null
  let inAccountSection = false

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue

    if (line === 'СекцияРасчСчет') {
      inAccountSection = true
      continue
    }
    if (line === 'КонецРасчСчет') {
      inAccountSection = false
      continue
    }
    if (line.startsWith('СекцияДокумент')) {
      current = {}
      continue
    }
    if (line === 'КонецДокумента') {
      if (current) {
        const doc = buildDocument(current, result.account, context)
        if (doc) result.documents.push(doc)
        else result.problems.push(`Документ без даты или суммы: № ${current['Номер'] ?? '?'}`)
      }
      current = null
      continue
    }
    if (line === 'КонецФайла') break

    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()

    if (current) {
      current[key] = value
      continue
    }
    if (key === 'РасчСчет' && !result.account) result.account = value
    else if (key === 'Отправитель' && !result.bankHint) result.bankHint = value
    else if (key === 'ДатаНачала') result.dateFrom = toIsoDate(value) ?? undefined
    else if (key === 'ДатаКонца') result.dateTo = toIsoDate(value) ?? undefined
    else if (inAccountSection && key === 'НачальныйОстаток') result.openingBalance = toAmount(value)
    else if (inAccountSection && key === 'КонечныйОстаток') result.closingBalance = toAmount(value)
  }

  return result
}

function buildDocument(
  fields: Record<string, string>,
  ourAccount: string,
  context: ClassifyContext,
): StatementDocument | null {
  const date = toIsoDate(
    fields['ДатаСписания'] || fields['ДатаПоступления'] || fields['Дата'] || '',
  )
  const amount = toAmount(fields['Сумма'] ?? '0')
  if (!date || amount === 0) return null

  const payerAccount = fields['ПлательщикСчет'] ?? ''
  const payeeAccount = fields['ПолучательСчет'] ?? ''
  const own = new Set([ourAccount, ...(context.ownAccounts ?? [])].filter(Boolean))

  // Направление определяем по нашему счёту. Если файл не содержит номера
  // счёта в шапке, опираемся на то, какая сторона заполнена датой проводки.
  let direction: 'in' | 'out'
  if (own.size > 0 && own.has(payeeAccount)) direction = 'in'
  else if (own.size > 0 && own.has(payerAccount)) direction = 'out'
  else direction = fields['ДатаПоступления'] ? 'in' : 'out'

  const payer = fields['Плательщик'] ?? fields['Плательщик1'] ?? ''
  const payee = fields['Получатель'] ?? fields['Получатель1'] ?? ''
  const payerInn = fields['ПлательщикИНН'] ?? ''
  const payeeInn = fields['ПолучательИНН'] ?? ''
  const purpose = fields['НазначениеПлатежа'] ?? ''

  const counterparty = direction === 'in' ? payer : payee
  const counterpartyInn = direction === 'in' ? payerInn : payeeInn

  const base = {
    direction,
    counterparty,
    counterpartyInn,
    purpose,
    payerInn,
    payeeInn,
  }
  const { flow, reason } = classifyFlow(base, context)

  return {
    number: fields['Номер'] ?? '',
    date,
    amount: Math.abs(amount),
    direction,
    payer,
    payerInn,
    payerAccount,
    payee,
    payeeInn,
    payeeAccount,
    purpose,
    counterparty,
    counterpartyInn,
    flow,
    flowReason: reason,
  }
}

/**
 * Превращает разобранную выписку в операции робота: по одной записи на день
 * и вид движения, чтобы список операций не разрастался на каждую платёжку.
 * Расходные документы отбрасываются — это приложение о выручке.
 */
export function statementToOperations(
  statement: ParsedStatement,
  params: { storeId: string; bank: BankId; organizationId?: string },
): Operation[] {
  const byKey = new Map<string, Operation>()
  for (const doc of statement.documents) {
    if (doc.direction === 'out') continue
    const key = `${doc.date}|${doc.flow}`
    const existing = byKey.get(key)
    if (existing) {
      existing.revenue += doc.amount
      const names = new Set((existing.counterparty ?? '').split(', ').filter(Boolean))
      if (doc.counterparty) names.add(doc.counterparty)
      existing.counterparty = [...names].slice(0, 5).join(', ')
      continue
    }
    byKey.set(key, {
      id: `bank-${params.bank}-${doc.date}-${doc.flow}-${Math.random().toString(36).slice(2, 8)}`,
      storeId: params.storeId,
      organizationId: params.organizationId,
      source: params.bank,
      flow: doc.flow,
      sourceType: 'bank_statement',
      counterparty: doc.counterparty,
      date: doc.date,
      // Для поступления на расчётный счёт дата зачисления и есть дата
      // получения дохода: деньги буквально пришли (п. 1 ст. 346.17 НК).
      // Поэтому обе даты совпадают, а базис — 'payout'. Выписка не является
      // источником даты признания для продаж маркетплейсов: те признаются по
      // своим отчётам, иначе одна продажа считалась бы дважды.
      cashDate: doc.date,
      cashDateBasis: 'payout',
      revenue: Math.round(doc.amount * 100) / 100,
      commission: 0,
      logistics: 0,
      ads: 0,
      otherExpenses: 0,
      note: `Выписка: ${doc.flowReason}`,
    })
  }
  return [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** Одна проводка, как её отдаёт API банка через сервер синхронизации. */
export interface BankApiRow {
  date: string
  amount: number
  direction: 'in' | 'out'
  counterparty: string
  counterpartyInn: string
  purpose: string
}

/**
 * Превращает проводки, полученные по API банка, в операции робота.
 *
 * Классификация идёт тем же `classifyFlow`, что и для файла выписки: правило
 * «что считать выручкой» должно быть ровно одно, иначе цифры по API и по
 * файлу разойдутся, и понять, какая из них верная, будет нечем.
 */
export function apiRowsToOperations(
  rows: BankApiRow[],
  params: { storeId: string; bank: BankId; organizationId?: string },
  context: ClassifyContext = {},
): Operation[] {
  const statement: ParsedStatement = {
    account: '',
    bankHint: params.bank,
    documents: rows.map((row, position) => {
      const { flow, reason } = classifyFlow(
        {
          direction: row.direction,
          counterparty: row.counterparty,
          counterpartyInn: row.counterpartyInn,
          purpose: row.purpose,
          payerInn: row.direction === 'in' ? row.counterpartyInn : '',
          payeeInn: row.direction === 'in' ? '' : row.counterpartyInn,
        },
        context,
      )
      return {
        number: String(position + 1),
        date: row.date,
        amount: Math.abs(row.amount),
        direction: row.direction,
        payer: row.direction === 'in' ? row.counterparty : '',
        payerInn: row.direction === 'in' ? row.counterpartyInn : '',
        payerAccount: '',
        payee: row.direction === 'in' ? '' : row.counterparty,
        payeeInn: row.direction === 'in' ? '' : row.counterpartyInn,
        payeeAccount: '',
        purpose: row.purpose,
        counterparty: row.counterparty,
        counterpartyInn: row.counterpartyInn,
        flow,
        flowReason: reason,
      }
    }),
    problems: [],
  }
  return statementToOperations(statement, params)
}
