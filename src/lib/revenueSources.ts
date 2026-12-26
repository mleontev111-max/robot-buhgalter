import type { BankId, MarketplaceId, RevenueSourceId } from '@/types'
import { MARKETPLACES } from '@/lib/marketplaces'
import { BANKS } from '@/lib/banks'

export type RevenueSourceKind = 'marketplace' | 'bank' | 'retail' | 'other'

export interface RevenueSourceInfo {
  id: RevenueSourceId
  name: string
  /** Фирменный цвет источника — для карточек подключений. */
  color: string
  kind: RevenueSourceKind
  /** Короткое пояснение, откуда берутся деньги этого источника. */
  hint: string
}

/**
 * Палитра графиков.
 *
 * Фирменные цвета для диаграммы не годятся: Ozon и Озон Банк — это один и тот
 * же синий, а Альфа-Банк и Яндекс Маркет — почти один и тот же красный, и на
 * диаграмме источники слились бы. Поэтому у графиков своя палитра, проверенная
 * на различимость, в том числе при дальтонизме.
 *
 * Цвет закреплён за источником в фиксированном порядке и не зависит от того,
 * какие источники попали в период: иначе при смене фильтра столбцы
 * перекрашивались бы и сравнивать периоды стало бы нельзя.
 */
const CHART_PALETTE: Record<string, string> = {
  ozon: '#257de0',
  wb: '#f47230',
  yandex: '#00b894',
  retail: '#f2a600',
  tochka: '#ee7fac',
  avito: '#008a17',
  alfa: '#6a4ce2',
  ozonbank: '#ec4647',
  other_bank: '#78716C',
  other: '#A8A29E',
}

/** Цвет источника на диаграмме. */
export const sourceChartColor = (id: RevenueSourceId | undefined): string =>
  CHART_PALETTE[id ?? 'other'] ?? CHART_PALETTE.other

const MARKETPLACE_IDS = MARKETPLACES.map((m) => m.id)
const BANK_IDS = BANKS.map((b) => b.id)

export const REVENUE_SOURCES: RevenueSourceInfo[] = [
  ...MARKETPLACES.map((m) => ({
    id: m.id as RevenueSourceId,
    name: m.name,
    color: m.color,
    kind: 'marketplace' as const,
    hint: 'Продажи по отчёту маркетплейса',
  })),
  {
    id: 'retail',
    name: 'Розничный магазин',
    color: '#CA8A04',
    kind: 'retail',
    hint: 'Касса и эквайринг торговой точки',
  },
  ...BANKS.map((b) => ({
    id: b.id as RevenueSourceId,
    name: b.name,
    color: b.color,
    kind: 'bank' as const,
    hint: 'Поступления на расчётный счёт',
  })),
  {
    id: 'other',
    name: 'Прочее',
    color: '#78716C',
    kind: 'other',
    hint: 'Ручной ввод и прочие поступления',
  },
]

const FALLBACK: RevenueSourceInfo = {
  id: 'other',
  name: 'Прочее',
  color: '#78716C',
  kind: 'other',
  hint: 'Ручной ввод и прочие поступления',
}

export const sourceInfo = (id: RevenueSourceId | undefined): RevenueSourceInfo =>
  REVENUE_SOURCES.find((s) => s.id === id) ?? FALLBACK

export const sourceName = (id: RevenueSourceId | undefined): string => sourceInfo(id).name

export const isMarketplaceSource = (id: RevenueSourceId | undefined): id is MarketplaceId =>
  MARKETPLACE_IDS.includes(id as MarketplaceId)

export const isBankSource = (id: RevenueSourceId | undefined): id is BankId =>
  BANK_IDS.includes(id as BankId)
