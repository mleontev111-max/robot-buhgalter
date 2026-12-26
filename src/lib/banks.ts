import type { BankId } from '@/types'

/**
 * Как именно робот может получать движения по расчётному счёту.
 *
 * `api` — банк отдаёт выписку по токену, который предприниматель выпускает
 *   сам в интернет-банке, без обращения к менеджеру.
 * `api_on_request` — API у банка есть, но доступ открывается по заявке:
 *   договор, сертификат, схема H2H. Выпустить токен самому нельзя.
 * `statement_file` — рабочий способ сегодня: выгрузка выписки из
 *   интернет-банка в формате «1С:Предприятие» и загрузка файла в робота.
 */
export type BankConnectivity = 'api' | 'api_on_request' | 'statement_file'

export interface BankInfo {
  id: BankId
  name: string
  color: string
  connectivity: BankConnectivity
  /** Что подставлять в поле токена. */
  tokenLabel: string
  /** Нужен ли идентификатор счёта отдельным полем. */
  needsAccountId: boolean
  accountIdLabel?: string
  cabinetUrl?: string
  /** Пошагово: где взять доступ. */
  howTo: string[]
  /** Честная оговорка о том, чего робот пока не умеет с этим банком. */
  caveat?: string
}

/**
 * Состояние на декабрь 2026. Проверено по документации банков, а не по
 * памяти: у Точки публичное самообслуживаемое API, у Альфы API есть, но
 * доступ выдаётся по заявке, у Озон Банка публичного API выписок найти не
 * удалось. Поэтому для двух последних основной путь — файл выписки, он
 * работает сразу и одинаково для любого банка.
 */
export const BANKS: BankInfo[] = [
  {
    id: 'tochka',
    name: 'Точка Банк',
    color: '#09B2B2',
    connectivity: 'api',
    tokenLabel: 'JWT-токен',
    needsAccountId: true,
    accountIdLabel: 'accountId (счёт/БИК)',
    cabinetUrl: 'https://enter.tochka.com/',
    howTo: [
      'Интернет-банк Точки → «Интеграции и API» → создать JWT-ключ',
      'В разрешениях оставить ТОЛЬКО ReadStatements и ReadAccounts',
      'Не выдавайте разрешения на платежи — роботу они не нужны',
      'Скопируйте токен и нажмите «Загрузить счета», робот подставит accountId сам',
    ],
  },
  {
    id: 'alfa',
    name: 'Альфа-Банк',
    color: '#EF3124',
    connectivity: 'api_on_request',
    tokenLabel: 'Токен Alfa API',
    needsAccountId: true,
    accountIdLabel: 'Номер счёта',
    cabinetUrl: 'https://alfabank.ru/sme/',
    howTo: [
      'Альфа-Бизнес под администратором → плитка «Alfa API» → подключить',
      'Банк подписывает договор, выпускает сертификат и выдаёт доступ по схеме H2H',
      'Если плитки нет — запрос менеджеру или на alfa_api@alfabank.ru',
      'Пока доступ не выдан, работайте через файл выписки — это полноценный путь',
    ],
    caveat:
      'Самостоятельно выпустить токен нельзя: Альфа открывает API по заявке и ' +
      'выдаёт сертификат. До этого выручка загружается файлом выписки.',
  },
  {
    id: 'ozonbank',
    name: 'Озон Банк',
    color: '#005BFF',
    connectivity: 'statement_file',
    tokenLabel: 'Токен',
    needsAccountId: true,
    accountIdLabel: 'Номер счёта',
    cabinetUrl: 'https://finance.ozon.ru/business',
    howTo: [
      'Кабинет Озон Банка → выписка по счёту за период',
      'Выгрузить в формате «1С:Предприятие» (файл .txt)',
      'Загрузить файл в робота на вкладке «Выписка из банка»',
      'Альтернатива для тех, кто ведёт 1С, — обмен через 1С:ДиректБанк',
    ],
    caveat:
      'Публичного API выписок у Озон Банка найти не удалось: банк предлагает ' +
      '1С:ДиректБанк и выгрузку файлом. Робот работает файлом выписки.',
  },
  {
    id: 'other_bank',
    name: 'Другой банк',
    color: '#78716C',
    connectivity: 'statement_file',
    tokenLabel: 'Токен',
    needsAccountId: false,
    howTo: [
      'Интернет-банк → выписка за период → выгрузка «1С:Предприятие» (.txt)',
      'Формат 1CClientBankExchange одинаков у всех российских банков',
      'Загрузите файл в робота на вкладке «Выписка из банка»',
    ],
  },
]

export const bankInfo = (id: BankId): BankInfo => BANKS.find((b) => b.id === id) ?? BANKS[3]
export const bankName = (id: BankId): string => bankInfo(id).name

/** Банки, к которым робот умеет ходить по API прямо сейчас. */
export const API_BANKS = BANKS.filter((b) => b.connectivity === 'api').map((b) => b.id)
