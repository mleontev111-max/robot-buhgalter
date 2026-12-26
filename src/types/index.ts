export type MarketplaceId = 'ozon' | 'wb' | 'yandex' | 'avito'

/** Банк, из которого приходят поступления на расчётный счёт. */
export type BankId = 'tochka' | 'ozonbank' | 'alfa' | 'other_bank'

/**
 * Источник выручки. Шире, чем маркетплейс: деньги приходят и с расчётного
 * счёта (сторонние платежи, эквайринг), и из розничной точки.
 */
export type RevenueSourceId = MarketplaceId | BankId | 'retail' | 'other'

/**
 * Что это за движение денег. Нужно, чтобы одна и та же выручка не
 * посчиталась дважды: продажа на Ozon уже учтена по отчёту маркетплейса,
 * поэтому выплата Ozon на расчётный счёт — не новая выручка, а перевод
 * уже учтённых денег.
 */
export type CashFlowKind =
  /** Выручка: входит в итог. */
  | 'revenue'
  /** Выплата маркетплейса на счёт — эти деньги уже посчитаны как выручка. */
  | 'marketplace_payout'
  /** Перевод между своими счетами. */
  | 'transfer'
  /** Расход (списание). */
  | 'expense'
  /** Прочее поступление, не являющееся выручкой (займ, возврат налога, взнос ИП). */
  | 'other'

/**
 * Откуда взята дата признания дохода (`Operation.cashDate`).
 *
 * УСН считается кассовым методом (п. 1 ст. 346.17 НК): доход признаётся днём
 * поступления денег ЛИБО днём «погашения задолженности (оплаты) иным
 * способом». При торговле через маркетплейс задолженность покупателя гасится
 * не в момент выплаты продавцу, поэтому Минфин (письма от 06.12.2024
 * № 03-11-06/2/123336, от 13.01.2025 № 03-11-11/1015, от 15.01.2025
 * № 03-11-11/1996) привязывает дату дохода к моменту возникновения у продавца
 * ПРАВА РАСПОРЯЖАТЬСЯ деньгами, а не к зачислению на расчётный счёт.
 *
 * Поэтому приоритет базисов именно такой: payment → sale → report. Базис
 * `payout` (дата выплаты на счёт) — более поздняя трактовка; он никогда не
 * выбирается автоматически и существует только для операций, где деньги
 * действительно пришли на счёт (банковская выписка).
 */
export type CashDateBasis =
  /** Дата денежного перевода от покупателя — ближе всего к норме НК. */
  | 'payment'
  /** Дата продажи из отчёта маркетплейса. */
  | 'sale'
  /** Дата отчёта/начисления: источник не отдаёт ничего точнее. */
  | 'report'
  /** Дата фактического зачисления на расчётный счёт. */
  | 'payout'

export type TaxRegime = 'usn6' | 'usn15' | 'npd' | 'psn' | 'osno'
export type VatMode = 'auto' | 'exempt' | 'vat5' | 'vat7' | 'vat22'
export type LegalForm = 'ip' | 'ooo'

export interface Store {
  id: string
  name: string
  legalForm?: LegalForm
  organizationId?: string
  taxRegistrationId?: string
  businessUnitId?: string
  channelIds?: string[]
  regime: TaxRegime
  usnIncomeRate?: number
  usnProfitRate?: number
  npdRate?: number
  vatMode?: VatMode
  priorYearRevenue?: number
  patentPotentialIncome?: number
  insurancePremiums: number
  hasEmployees: boolean
  patentCost?: number
}

export interface Operation {
  id: string
  storeId: string
  organizationId?: string
  businessUnitId?: string
  channelId?: string
  taxRegistrationId?: string
  sourceType?:
    'marketplace_api' | 'bank_statement' | 'cash_register' | 'ofd' | 'excel' | 'csv' | 'manual'
  /**
   * Маркетплейс операции. Необязателен: у банковских и розничных
   * поступлений маркетплейса нет — у них заполнен только `source`.
   */
  marketplace?: MarketplaceId
  /**
   * Источник выручки. Для операций маркетплейсов совпадает с `marketplace`;
   * у банковских и розничных операций указывает банк или розницу. Поле
   * необязательное ради совместимости со старыми локальными данными —
   * читать его следует как `operation.source ?? operation.marketplace`.
   */
  source?: RevenueSourceId
  /** Вид движения денег. Если не задан, операция считается выручкой. */
  flow?: CashFlowKind
  /** Контрагент из банковской выписки — для разбора поступлений. */
  counterparty?: string
  /**
   * Дата реализации: отчётная дата источника. Её нельзя подменять датой
   * признания дохода — она нужна для НДС (момент определения базы по
   * ст. 167 НК — отгрузка, а не оплата), для сверки с отчётом маркетплейса
   * и для границ действия патента.
   */
  date: string
  /**
   * Дата признания дохода по кассовому методу УСН. Поле необязательное ради
   * совместимости со старыми локальными данными: если его нет, читать как
   * `operation.cashDate ?? operation.date`, и тогда операция считается ровно
   * так же, как до появления этого поля. См. `recognitionDate` в lib/tax.ts —
   * единственное место, где выбирается дата отбора в период.
   */
  cashDate?: string
  /** Откуда взята `cashDate`. Диагностическое поле: на расчёт не влияет,
   * но позволяет честно сказать в summary, какой базис реально применён. */
  cashDateBasis?: CashDateBasis
  revenue: number
  commission: number
  logistics: number
  ads: number
  otherExpenses: number
  note?: string
}

export interface SyncCoverage {
  dateFrom: string
  dateTo: string
  operationCount: number
  sourceMode?: 'financial' | 'orders' | 'fallback'
  complete?: boolean
  /** Лучшая дата признания дохода, которую умеет отдать этот источник. */
  cashBasis?: CashDateBasis
  warning?: string
}

/** Зашифрованный AES-GCM секрет: см. src/lib/secretCrypto.ts. Не содержит
 * пароль пользователя и сам по себе бесполезен без него. */
export interface EncryptedSecret {
  /** base64, случайный IV на каждое шифрование */
  iv: string
  ciphertext: string
}

/**
 * Одно подключение = один отдельный внешний кабинет/аккаунт.
 *
 * clientId/apiKey — рабочие значения в открытом виде, существуют только в
 * памяти (React-стейт) на время разблокированной сессии вкладки; в
 * localStorage вместо них пишется `secret` (см. src/lib/storage.ts). Если
 * шифрование ключей у пользователя не включено, secret отсутствует и
 * clientId/apiKey хранятся как раньше — открытым текстом.
 */
export interface ApiCredential {
  id?: string
  name?: string
  storeId: string
  marketplace: MarketplaceId
  clientId: string
  apiKey: string
  secret?: EncryptedSecret
  updatedAt: string
  organizationId?: string
  channelId?: string
  lastSyncAt?: string
  lastSyncCoverage?: SyncCoverage
}

/**
 * Подключение к банку. Отдельно от ApiCredential: у банка не пара
 * Client-Id/Api-Key, а токен и идентификатор счёта, и, что важнее, цена
 * ошибки другая — поэтому токен должен быть выпущен ТОЛЬКО на чтение
 * выписок. Робот никогда не вызывает платёжные методы.
 */
export interface BankCredential {
  id: string
  name?: string
  storeId: string
  organizationId?: string
  bank: BankId
  /** Токен только на чтение выписок (Точка: JWT с разрешением ReadStatements). */
  apiKey: string
  /** Идентификатор счёта в API банка. У Точки это `<счёт>/<БИК>`. */
  accountId?: string
  /** Зашифрованная версия токена — то, что реально уходит в localStorage. */
  secret?: EncryptedSecret
  updatedAt: string
  lastSyncAt?: string
  lastSyncCoverage?: SyncCoverage
}

export type TaxPaymentKind = 'usn' | 'patent' | 'insurance_fixed' | 'insurance_1pct' | 'other'
export interface TaxPayment {
  id: string
  organizationId: string
  kind: TaxPaymentKind
  amount: number
  paidAt: string
  obligationId?: string
  note?: string
  source?: 'manual' | 'bank' | 'ens'
}

export type Section =
  | 'revenue'
  | 'dashboard'
  | 'organizations'
  | 'operations'
  | 'taxes'
  | 'connections'
  | 'banks'
  | 'settings'

export interface AppState {
  stores: Store[]
  operations: Operation[]
  credentials: ApiCredential[]
  /** Подключения к банкам (см. BankCredential). */
  bankCredentials?: BankCredential[]
  /** Соль PBKDF2 для шифрования API-ключей (не секрет, генерируется один раз
   * при первом включении шифрования). См. src/lib/secretCrypto.ts. */
  credentialsSalt?: string
  taxPayments?: TaxPayment[]
  users?: import('./domain').UserAccount[]
  organizations?: import('./domain').Organization[]
  taxRegistrations?: import('./domain').TaxRegistration[]
  businessUnits?: import('./domain').BusinessUnit[]
  salesChannels?: import('./domain').SalesChannel[]
  accessGrants?: import('./domain').AccessGrant[]
  subscriptions?: import('./domain').Subscription[]
  schemaVersion?: number
}

export type {
  AccessGrant,
  BusinessUnit,
  BusinessUnitType,
  DataSourceType,
  Organization,
  OrganizationStatus,
  PatentProfile,
  SalesChannel,
  SalesChannelType,
  Subscription,
  SubscriptionPlan,
  TaxRegistration,
  UserAccount,
  UserRole,
} from './domain'
