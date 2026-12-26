import { describe, expect, it } from 'vitest'
import type { Operation } from '@/types'
import { buildRevenueReport, monthPeriod, quarterPeriod, yearPeriod } from '@/lib/revenue'
import { sumOps } from '@/lib/tax'

const op = (patch: Partial<Operation> & Pick<Operation, 'date' | 'revenue'>): Operation => ({
  id: `op-${Math.random().toString(36).slice(2, 8)}`,
  storeId: 'store-1',
  commission: 0,
  logistics: 0,
  ads: 0,
  otherExpenses: 0,
  ...patch,
})

describe('периоды', () => {
  it('год охватывает весь календарный год', () => {
    expect(yearPeriod(2026)).toEqual({ from: '2026-01-01', to: '2026-12-31', label: '2026 год' })
  })

  it('квартал заканчивается последним днём третьего месяца', () => {
    expect(quarterPeriod(2026, 1).to).toBe('2026-03-31')
    expect(quarterPeriod(2026, 3)).toEqual({
      from: '2026-07-01',
      to: '2026-09-30',
      label: '3 квартал 2026',
    })
  })

  it('месяц учитывает разную длину месяцев и високосный год', () => {
    expect(monthPeriod(2026, 2).to).toBe('2026-02-28')
    expect(monthPeriod(2028, 2).to).toBe('2028-02-29')
    expect(monthPeriod(2026, 4).to).toBe('2026-04-30')
  })
})

describe('выручка по источникам', () => {
  it('складывает маркетплейсы, розницу и сторонние платежи', () => {
    const report = buildRevenueReport(
      [
        op({ date: '2026-03-10', revenue: 100_000, source: 'ozon', marketplace: 'ozon' }),
        op({ date: '2026-03-11', revenue: 50_000, source: 'wb', marketplace: 'wb' }),
        op({ date: '2026-03-12', revenue: 30_000, source: 'retail' }),
        op({ date: '2026-03-13', revenue: 20_000, source: 'tochka', flow: 'revenue' }),
      ],
      yearPeriod(2026),
    )
    expect(report.total).toBe(200_000)
    expect(report.bySource.map((s) => s.source)).toEqual(['ozon', 'wb', 'retail', 'tochka'])
    expect(report.bySource[0].share).toBeCloseTo(0.5, 6)
  })

  it('не считает выплату маркетплейса выручкой второй раз', () => {
    const ops = [
      // Продажи на Ozon по отчёту маркетплейса — это и есть выручка.
      op({ date: '2026-03-10', revenue: 100_000, source: 'ozon', marketplace: 'ozon' }),
      // Те же деньги пришли на счёт в Точке. Это не новая выручка.
      op({
        date: '2026-03-25',
        revenue: 92_000,
        source: 'tochka',
        flow: 'marketplace_payout',
        counterparty: 'ООО "ИНТЕРНЕТ РЕШЕНИЯ"',
      }),
    ]
    const report = buildRevenueReport(ops, yearPeriod(2026))
    expect(report.total).toBe(100_000)
    expect(report.excluded.marketplacePayouts).toBe(92_000)
    expect(report.bankInflow).toBe(92_000)
  })

  it('не считает выручкой переводы между своими счетами и прочие поступления', () => {
    const report = buildRevenueReport(
      [
        op({ date: '2026-05-01', revenue: 10_000, source: 'retail' }),
        op({ date: '2026-05-02', revenue: 500_000, source: 'tochka', flow: 'transfer' }),
        op({ date: '2026-05-03', revenue: 7_000, source: 'alfa', flow: 'other' }),
        op({ date: '2026-05-04', revenue: 3_000, source: 'alfa', flow: 'expense' }),
      ],
      yearPeriod(2026),
    )
    expect(report.total).toBe(10_000)
    expect(report.excluded.transfers).toBe(500_000)
    expect(report.excluded.other).toBe(7_000)
    expect(report.excluded.expenses).toBe(3_000)
  })

  it('режет период по датам и по магазинам', () => {
    const ops = [
      op({ date: '2025-12-31', revenue: 1_000, source: 'ozon' }),
      op({ date: '2026-01-01', revenue: 2_000, source: 'ozon' }),
      op({ date: '2026-12-31', revenue: 4_000, source: 'ozon', storeId: 'store-2' }),
      op({ date: '2027-01-01', revenue: 8_000, source: 'ozon' }),
    ]
    expect(buildRevenueReport(ops, yearPeriod(2026)).total).toBe(6_000)
    expect(buildRevenueReport(ops, yearPeriod(2026), { storeIds: ['store-1'] }).total).toBe(2_000)
  })
})

describe('помесячная картина', () => {
  it('показывает все 12 месяцев года, включая пустые', () => {
    const report = buildRevenueReport(
      [op({ date: '2026-07-15', revenue: 90_000, source: 'wb' })],
      yearPeriod(2026),
    )
    expect(report.byMonth).toHaveLength(12)
    expect(report.byMonth[0]).toMatchObject({ month: '2026-01', total: 0 })
    expect(report.byMonth[6]).toMatchObject({ month: '2026-07', total: 90_000 })
    expect(report.byMonth[6].bySource).toEqual({ wb: 90_000 })
  })

  it('сумма месяцев сходится с итогом периода', () => {
    const ops = Array.from({ length: 12 }, (_, i) =>
      op({
        date: `2026-${String(i + 1).padStart(2, '0')}-05`,
        revenue: (i + 1) * 1_111.11,
        source: 'ozon',
      }),
    )
    const report = buildRevenueReport(ops, yearPeriod(2026))
    const sum = report.byMonth.reduce((a, m) => a + m.total, 0)
    expect(Math.round(sum * 100) / 100).toBe(report.total)
  })
})

describe('предупреждения', () => {
  it('просит проверить поступления на счёт без контрагента', () => {
    const report = buildRevenueReport(
      [op({ date: '2026-02-02', revenue: 40_000, source: 'tochka', flow: 'revenue' })],
      yearPeriod(2026),
    )
    expect(report.warnings.join(' ')).toContain('без контрагента')
  })

  it('молчит, когда данные разобраны', () => {
    const report = buildRevenueReport(
      [
        op({ date: '2026-02-02', revenue: 40_000, source: 'ozon', marketplace: 'ozon' }),
        op({
          date: '2026-02-20',
          revenue: 38_000,
          source: 'tochka',
          flow: 'marketplace_payout',
          counterparty: 'ООО "ИНТЕРНЕТ РЕШЕНИЯ"',
        }),
      ],
      yearPeriod(2026),
    )
    expect(report.warnings).toEqual([])
  })
})

describe('защита налогового расчёта', () => {
  it('sumOps не складывает выплаты маркетплейсов в налоговую базу', () => {
    const ops = [
      op({ date: '2026-03-10', revenue: 100_000, source: 'ozon', marketplace: 'ozon' }),
      op({ date: '2026-03-25', revenue: 92_000, source: 'tochka', flow: 'marketplace_payout' }),
      op({ date: '2026-03-26', revenue: 500_000, source: 'tochka', flow: 'transfer' }),
    ]
    expect(sumOps(ops).revenue).toBe(100_000)
  })

  it('операции без flow остаются выручкой — старые данные не теряются', () => {
    expect(sumOps([op({ date: '2026-03-10', revenue: 55_000, marketplace: 'wb' })]).revenue).toBe(
      55_000,
    )
  })
})
