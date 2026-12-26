/**
 * Read-only коннекторы к банкам.
 *
 * Робот только читает выписку. Ни один метод здесь не создаёт платёжных
 * поручений и вообще ничего не меняет в банке. Токен, который вы выпускаете,
 * тоже должен быть только на чтение: разрешение ReadStatements (и ReadAccounts,
 * чтобы робот сам подставил номер счёта). Если токену выданы платёжные права,
 * отзовите его и выпустите новый — роботу они не нужны.
 */

const TOCHKA_BASE = process.env.TOCHKA_API_BASE ?? 'https://enter.tochka.com/uapi'

async function bankFetch(url, { method = 'GET', token, body, timeoutMs = 60000 } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    if (!res.ok) {
      const message =
        json?.Errors?.[0]?.message ??
        json?.message ??
        json?.error_description ??
        json?.error ??
        text.slice(0, 300)
      const err = new Error(`HTTP ${res.status}: ${message}`)
      err.status = res.status
      throw err
    }
    return json
  } finally {
    clearTimeout(timer)
  }
}

/* ============================ ТОЧКА БАНК ============================ */

/** Счета, к которым у токена есть доступ. */
async function tochkaAccounts({ apiKey }) {
  const data = await bankFetch(`${TOCHKA_BASE}/open-banking/v1.0/accounts`, { token: apiKey })
  const list = data?.Data?.Account ?? data?.Data?.accounts ?? []
  return list.map((account) => ({
    accountId: account.accountId ?? account.account_id ?? '',
    currency: account.currency ?? '',
    status: account.status ?? '',
    name: account.accountDetails?.[0]?.identification ?? account.accountId ?? '',
  }))
}

/**
 * Выписка формируется асинхронно: сначала Init Statement возвращает
 * statementId, затем выписку нужно забрать отдельным запросом, дождавшись
 * готовности.
 */
async function tochkaStatement({ apiKey, accountId, dateFrom, dateTo }) {
  if (!accountId) throw new Error('Не указан accountId. Нажмите «Загрузить счета».')

  const init = await bankFetch(`${TOCHKA_BASE}/open-banking/v1.0/statements`, {
    method: 'POST',
    token: apiKey,
    body: {
      Data: {
        Statement: {
          accountId,
          startDateTime: `${dateFrom}T00:00:00Z`,
          endDateTime: `${dateTo}T23:59:59Z`,
        },
      },
    },
  })
  const statementId =
    init?.Data?.Statement?.statementId ?? init?.Data?.statementId ?? init?.statementId
  if (!statementId) {
    throw new Error(`Банк не вернул statementId. Ответ: ${JSON.stringify(init).slice(0, 400)}`)
  }

  // Ждём готовности. Банк готовит выписку не мгновенно.
  let statement = null
  for (let attempt = 0; attempt < 20; attempt++) {
    const data = await bankFetch(
      `${TOCHKA_BASE}/open-banking/v1.0/accounts/${encodeURIComponent(accountId)}/statements/${encodeURIComponent(statementId)}`,
      { token: apiKey },
    )
    const payload = data?.Data?.Statement
    statement = Array.isArray(payload) ? payload[0] : payload
    const status = String(statement?.status ?? '').toLowerCase()
    if (status && (status.includes('process') || status.includes('creat'))) {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      continue
    }
    break
  }
  if (!statement) throw new Error('Банк не вернул выписку по statementId')
  return statement
}

const pick = (object, keys) => {
  for (const key of keys) {
    const value = key.split('.').reduce((acc, part) => (acc == null ? acc : acc[part]), object)
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

const isoDay = (value) => {
  if (!value) return null
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

/**
 * Приводит проводки Точки к виду, который понимает робот.
 *
 * Названия полей взяты из документации Точки (Open Banking v1.0). Если банк
 * вернёт что-то другое, функция не молчит и не подставляет нули: она бросает
 * ошибку с реальными ключами ответа — лучше честная ошибка, чем тихо
 * заниженная выручка.
 */
export function tochkaTransactionsToRows(statement) {
  const transactions = statement?.Transaction ?? statement?.transactions ?? []
  if (!Array.isArray(transactions)) return []
  return transactions.map((tx, position) => {
    const amount = Number(pick(tx, ['Amount.amount', 'amount.amount', 'amount']) ?? NaN)
    const date = isoDay(
      pick(tx, ['bookingDateTime', 'BookingDateTime', 'valueDateTime', 'documentProcessDate']),
    )
    if (!Number.isFinite(amount) || !date) {
      throw new Error(
        `Проводка №${position + 1} из выписки Точки разобрана не полностью. ` +
          `Ключи ответа: ${Object.keys(tx).join(', ')}. ` +
          'Сообщите об этом — нужно поправить соответствие полей.',
      )
    }
    const indicator = String(
      pick(tx, ['creditDebitIndicator', 'CreditDebitIndicator']) ?? '',
    ).toLowerCase()
    const direction = indicator.startsWith('credit') ? 'in' : 'out'
    const side =
      direction === 'in' ? ['DebtorParty', 'debtorParty'] : ['CreditorParty', 'creditorParty']
    return {
      date,
      amount: Math.abs(amount),
      direction,
      counterparty: String(
        pick(
          tx,
          side.map((s) => `${s}.name`),
        ) ?? '',
      ),
      counterpartyInn: String(
        pick(
          tx,
          side.map((s) => `${s}.inn`),
        ) ?? '',
      ),
      purpose: String(pick(tx, ['description', 'Description', 'paymentPurpose']) ?? ''),
    }
  })
}

async function tochkaSync({ apiKey, accountId, dateFrom, dateTo }) {
  const statement = await tochkaStatement({ apiKey, accountId, dateFrom, dateTo })
  return {
    account: accountId,
    dateFrom,
    dateTo,
    openingBalance: Number(pick(statement, ['startBalance.amount.amount']) ?? 0) || undefined,
    closingBalance: Number(pick(statement, ['endBalance.amount.amount']) ?? 0) || undefined,
    rows: tochkaTransactionsToRows(statement),
  }
}

async function tochkaTest({ apiKey }) {
  const accounts = await tochkaAccounts({ apiKey })
  if (accounts.length === 0) {
    throw new Error('Токен принят, но счетов не видно. Проверьте разрешение ReadAccounts.')
  }
  return accounts
}

/* =============================== РЕЕСТР =============================== */

/**
 * Только Точка: у неё публичное API, токен для которого предприниматель
 * выпускает сам. Альфа-Банк открывает API по заявке с сертификатом, а
 * публичного API выписок Озон Банка найти не удалось — для них рабочий путь
 * сегодня это выгрузка выписки файлом (формат «1С:Предприятие»), которую
 * робот разбирает на стороне браузера.
 */
export const BANK_SYNCERS = { tochka: tochkaSync }
export const BANK_TESTERS = { tochka: tochkaTest }
export const BANK_ACCOUNTS = { tochka: tochkaAccounts }
