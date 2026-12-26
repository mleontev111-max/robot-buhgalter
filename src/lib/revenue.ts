import type { CashFlowKind, Operation, RevenueSourceId } from '@/types'
import { isBankSource, sourceInfo } from '@/lib/revenueSources'
import { type RecognitionBasis, filterPeriod, recognitionDate } from '@/lib/tax'

export interface RevenuePeriod {
  from: string
  to: string
  label: string
}

export interface SourceRevenue {
  source: RevenueSourceId
  name: string
  color: string
  kind: 'marketplace' | 'bank' | 'retail' | 'other'
  revenue: number
  /** Доля в выручке периода, 0…1. */
  share: number
  operations: number
  firstDate?: string
  lastDate?: string
}

export interface MonthRevenue {
  /** YYYY-MM */
  month: string
  label: string
  total: number
  /** Выручка по источникам внутри месяца. */
  bySource: Record<string, number>
}

export interface ExcludedMoney {
  /** Выплаты маркетплейсов на расчётный счёт. */
  marketplacePayouts: number
  /** Переводы между своими счетами. */
  transfers: number
  /** Прочие поступления, не являющиеся выручкой. */
  other: number
  /** Списания со счёта. */
  expenses: number
}

export interface RevenueReport {
  period: RevenuePeriod
  /** Главная цифра: выручка за период. */
  total: number
  bySource: SourceRevenue[]
  byMonth: MonthRevenue[]
  /** Сколько денег прошло мимо выручки и почему. */
  excluded: ExcludedMoney
  /** Сколько всего поступило на расчётные счета (не выручка, а движение денег). */
  bankInflow: number
  /** Что стоит проверить руками. */
  warnings: string[]
}

const MONTHS = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
]

const monthLabel = (ym: string) => {
  const [y, m] = ym.split('-')
  const index = Number(m) - 1
  return `${MONTHS[index] ?? m} ${y}`
}

const flowOf = (op: Operation): CashFlowKind => op.flow ?? 'revenue'
const sourceOf = (op: Operation): RevenueSourceId => op.source ?? op.marketplace ?? 'other'

/** Период: весь календарный год. */
export const yearPeriod = (year: number): RevenuePeriod => ({
  from: `${year}-01-01`,
  to: `${year}-12-31`,
  label: `${year} год`,
})

/** Период: один месяц (month — 1…12). */
export const monthPeriod = (year: number, month: number): RevenuePeriod => ({
  from: `${year}-${String(month).padStart(2, '0')}-01`,
  to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  label: `${MONTHS[month - 1]} ${year}`,
})

/** Период: квартал (quarter — 1…4). */
export const quarterPeriod = (year: number, quarter: number): RevenuePeriod => ({
  from: `${year}-${String(quarter * 3 - 2).padStart(2, '0')}-01`,
  to: new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10),
  label: `${quarter} квартал ${year}`,
})

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Считает выручку за период по всем источникам.
 *
 * Выручкой считаются только операции с `flow: 'revenue'` (или без `flow` —
 * такие записи делались до появления банков и всегда были выручкой).
 * Выплата маркетплейса, пришедшая на расчётный счёт, в выручку НЕ входит:
 * эти деньги уже посчитаны по отчёту маркетплейса, и сложить одно с другим
 * значит удвоить выручку. Такие суммы показываются отдельно, в `excluded`,
 * чтобы было видно, куда делась разница между оборотом по счёту и выручкой.
 */
export function buildRevenueReport(
  operations: Operation[],
  period: RevenuePeriod,
  options: { storeIds?: string[]; basis?: RecognitionBasis } = {},
): RevenueReport {
  const storeFilter = options.storeIds ? new Set(options.storeIds) : null
  // Выручка показывается по тому же базису, по которому считается налог:
  // иначе цифра в разделе «Выручка» не сойдётся с налоговой базой, и понять,
  // какая из них верная, будет нечем.
  const basis = options.basis ?? 'cash'
  const ops = filterPeriod(
    operations.filter((op) => !storeFilter || storeFilter.has(op.storeId)),
    period,
    basis,
  )

  const revenueOps = ops.filter((op) => flowOf(op) === 'revenue')

  const excluded: ExcludedMoney = {
    marketplacePayouts: 0,
    transfers: 0,
    other: 0,
    expenses: 0,
  }
  for (const op of ops) {
    const flow = flowOf(op)
    if (flow === 'marketplace_payout') excluded.marketplacePayouts += op.revenue
    else if (flow === 'transfer') excluded.transfers += op.revenue
    else if (flow === 'other') excluded.other += op.revenue
    else if (flow === 'expense') excluded.expenses += op.revenue
  }

  const total = revenueOps.reduce((sum, op) => sum + op.revenue, 0)

  // --- по источникам ---
  const sourceAcc = new Map<RevenueSourceId, { revenue: number; count: number; dates: string[] }>()
  for (const op of revenueOps) {
    const id = sourceOf(op)
    const acc = sourceAcc.get(id) ?? { revenue: 0, count: 0, dates: [] }
    acc.revenue += op.revenue
    acc.count += 1
    acc.dates.push(recognitionDate(op, basis))
    sourceAcc.set(id, acc)
  }
  const bySource: SourceRevenue[] = [...sourceAcc.entries()]
    .map(([source, acc]) => {
      const info = sourceInfo(source)
      const dates = acc.dates.sort()
      return {
        source,
        name: info.name,
        color: info.color,
        kind: info.kind,
        revenue: round2(acc.revenue),
        share: total > 0 ? acc.revenue / total : 0,
        operations: acc.count,
        firstDate: dates[0],
        lastDate: dates[dates.length - 1],
      }
    })
    .sort((a, b) => b.revenue - a.revenue)

  // --- по месяцам: показываем все месяцы периода, включая пустые ---
  const monthAcc = new Map<string, MonthRevenue>()
  const startYear = Number(period.from.slice(0, 4))
  const startMonth = Number(period.from.slice(5, 7))
  const endYear = Number(period.to.slice(0, 4))
  const endMonth = Number(period.to.slice(5, 7))
  for (let y = startYear, m = startMonth; y < endYear || (y === endYear && m <= endMonth);) {
    const ym = `${y}-${String(m).padStart(2, '0')}`
    monthAcc.set(ym, { month: ym, label: monthLabel(ym), total: 0, bySource: {} })
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  for (const op of revenueOps) {
    const ym = recognitionDate(op, basis).slice(0, 7)
    const entry = monthAcc.get(ym) ?? {
      month: ym,
      label: monthLabel(ym),
      total: 0,
      bySource: {},
    }
    entry.total += op.revenue
    const id = sourceOf(op)
    entry.bySource[id] = (entry.bySource[id] ?? 0) + op.revenue
    monthAcc.set(ym, entry)
  }
  const byMonth = [...monthAcc.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((entry) => ({
      ...entry,
      total: round2(entry.total),
      bySource: Object.fromEntries(Object.entries(entry.bySource).map(([k, v]) => [k, round2(v)])),
    }))

  // --- сколько прошло через расчётные счета ---
  const bankInflow = round2(
    ops
      .filter((op) => isBankSource(sourceOf(op)) && flowOf(op) !== 'expense')
      .reduce((sum, op) => sum + op.revenue, 0),
  )

  // --- что проверить руками ---
  const warnings: string[] = []
  const unclassifiedBank = revenueOps.filter((op) => isBankSource(sourceOf(op)) && !op.counterparty)
  if (unclassifiedBank.length > 0) {
    warnings.push(
      `Поступлений с расчётного счёта без контрагента: ${unclassifiedBank.length}. ` +
        'Проверьте, нет ли среди них выплат маркетплейсов — они уже посчитаны ' +
        'как выручка по отчётам и не должны складываться повторно.',
    )
  }
  const marketplaceSources = new Set(
    bySource.filter((s) => s.kind === 'marketplace').map((s) => s.source),
  )
  if (marketplaceSources.size > 0 && excluded.marketplacePayouts === 0 && bankInflow > 0) {
    warnings.push(
      'На счёт поступали деньги, но ни одно поступление не распознано как ' +
        'выплата маркетплейса. Если выплаты есть, отметьте их — иначе они ' +
        'посчитаются выручкой второй раз.',
    )
  }
  if (basis === 'cash') {
    const shifted = revenueOps.filter((op) => (op.cashDate ?? op.date) !== op.date)
    if (shifted.length > 0) {
      warnings.push(
        `Выручка показана по дате признания дохода (кассовый метод УСН): у ${shifted.length} ` +
          'операций она отличается от даты отчёта источника. Для сверки с кабинетом ' +
          'маркетплейса нужна дата реализации, а не эта.',
      )
    }
  }
  if (total === 0 && ops.length > 0) {
    warnings.push(
      'За период есть операции, но выручки нет: все движения отнесены к ' +
        'выплатам, переводам или расходам.',
    )
  }

  return {
    period,
    total: round2(total),
    bySource,
    byMonth,
    excluded: {
      marketplacePayouts: round2(excluded.marketplacePayouts),
      transfers: round2(excluded.transfers),
      other: round2(excluded.other),
      expenses: round2(excluded.expenses),
    },
    bankInflow,
    warnings,
  }
}
