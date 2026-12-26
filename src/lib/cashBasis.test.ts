import { describe, expect, it } from 'vitest'
import type { Operation, Store } from '@/types'
import {
  calcTax,
  cashBasisBreakdown,
  filterPeriod,
  quarterlyAdvances,
  recognitionDate,
  sumOps,
} from './tax'
import { buildRevenueReport, yearPeriod } from './revenue'

const store = (overrides: Partial<Store> = {}): Store => ({
  id: 'store-1',
  name: 'Магазин',
  regime: 'usn6',
  insurancePremiums: 0,
  hasEmployees: false,
  ...overrides,
})

const op = (overrides: Partial<Operation> = {}): Operation => ({
  id: 'op-1',
  storeId: 'store-1',
  marketplace: 'ozon',
  source: 'ozon',
  flow: 'revenue',
  date: '2026-06-15',
  revenue: 100_000,
  commission: 0,
  logistics: 0,
  ads: 0,
  otherExpenses: 0,
  ...overrides,
})

describe('дата признания дохода', () => {
  it('без cashDate обе базы дают дату реализации — старые данные считаются как раньше', () => {
    const legacy = op({ date: '2026-06-15' })
    delete legacy.cashDate
    delete legacy.cashDateBasis
    expect(recognitionDate(legacy, 'accrual')).toBe('2026-06-15')
    expect(recognitionDate(legacy, 'cash')).toBe('2026-06-15')
  })

  it('с cashDate кассовая база берёт её, а отчётная — дату реализации', () => {
    const shifted = op({ date: '2027-01-05', cashDate: '2026-12-30', cashDateBasis: 'payment' })
    expect(recognitionDate(shifted, 'cash')).toBe('2026-12-30')
    expect(recognitionDate(shifted, 'accrual')).toBe('2027-01-05')
  })

  it('не меняет фильтр flow: выплата маркетплейса не попадает в налоговую базу', () => {
    const ops = [
      op({ id: 'sale', date: '2026-12-28', cashDate: '2026-12-28', cashDateBasis: 'sale' }),
      op({
        id: 'payout',
        source: 'tochka',
        flow: 'marketplace_payout',
        date: '2027-01-15',
        cashDate: '2027-01-15',
        cashDateBasis: 'payout',
        revenue: 100_000,
      }),
    ]
    expect(sumOps(ops).revenue).toBe(100_000)
  })
})

describe('стык года: продажа декабря, отчёт января', () => {
  // Декабрьская продажа, которую маркетплейс показал в январском отчёте.
  // По п. 1 ст. 346.17 НК и разъяснениям Минфина доход возникает, когда
  // у продавца появилось право распоряжаться деньгами, то есть в декабре.
  const decemberSale = op({
    date: '2027-01-05',
    cashDate: '2026-12-30',
    cashDateBasis: 'payment',
    revenue: 500_000,
  })
  const januarySale = op({
    id: 'op-2',
    date: '2027-01-20',
    cashDate: '2027-01-18',
    cashDateBasis: 'payment',
    revenue: 300_000,
  })

  it('кассовая база относит её к 2026 году', () => {
    const ops2026 = filterPeriod([decemberSale, januarySale], yearPeriod(2026), 'cash')
    expect(ops2026.map((o) => o.id)).toEqual(['op-1'])
    expect(sumOps(ops2026).revenue).toBe(500_000)
  })

  it('отчётная база оставляет её в 2027 году — для сверки с кабинетом', () => {
    const ops2026 = filterPeriod([decemberSale, januarySale], yearPeriod(2026), 'accrual')
    expect(ops2026).toHaveLength(0)
    expect(
      sumOps(filterPeriod([decemberSale, januarySale], yearPeriod(2027), 'accrual')).revenue,
    ).toBe(800_000)
  })

  it('аванс по УСН за 1 квартал 2027 не включает декабрьскую продажу', () => {
    const q1 = quarterlyAdvances(store(), [decemberSale, januarySale], 2027)[0]
    expect(q1.calc.revenue).toBe(300_000)
  })
})

describe('квартальный стык', () => {
  it('продажа марта, попавшая в апрельский отчёт, входит в аванс 1 квартала', () => {
    const marchSale = op({
      date: '2026-04-03',
      cashDate: '2026-03-31',
      cashDateBasis: 'sale',
      revenue: 200_000,
    })
    const advances = quarterlyAdvances(store(), [marchSale], 2026)
    // Выручка уже в 1 квартале, хотя отчёт маркетплейса датирован апрелем.
    expect(advances[0].calc.revenue).toBe(200_000)
    expect(advances[0].calc.taxGross).toBeCloseTo(12_000, 2)
    // Полугодие не добавляет её второй раз.
    expect(advances[1].calc.revenue).toBe(200_000)
  })

  it('по отчётной дате та же продажа ушла бы во 2 квартал', () => {
    const marchSale = op({ date: '2026-04-03', revenue: 200_000 })
    delete marchSale.cashDate
    delete marchSale.cashDateBasis
    const advances = quarterlyAdvances(store(), [marchSale], 2026)
    expect(advances[0].calc.revenue).toBe(0)
    expect(advances[1].calc.revenue).toBe(200_000)
  })
})

describe('банковской выписки нет', () => {
  // Это штатная ситуация: владелец может подключить маркетплейс без банка.
  // Дата признания берётся из отчёта маркетплейса, поэтому отсутствие выписки
  // не должно менять ни одной цифры.
  const marketplaceOnly = [
    op({
      id: 'op-1',
      date: '2026-03-20',
      cashDate: '2026-03-18',
      cashDateBasis: 'payment',
      revenue: 400_000,
      sourceType: 'marketplace_api',
    }),
    op({
      id: 'op-2',
      date: '2026-09-10',
      cashDate: '2026-09-08',
      cashDateBasis: 'payment',
      revenue: 600_000,
      sourceType: 'marketplace_api',
    }),
  ]

  it('выручка и налог считаются полностью без единой банковской операции', () => {
    const ops = filterPeriod(marketplaceOnly, yearPeriod(2026), 'cash')
    expect(ops).toHaveLength(2)
    const calc = calcTax(store(), ops, 2026)
    expect(calc.revenue).toBe(1_000_000)
    expect(calc.taxGross).toBeCloseTo(60_000, 2)
  })

  it('не предупреждает об отсутствии выписки и ничего не пересчитывает молча', () => {
    const calc = calcTax(store(), marketplaceOnly, 2026)
    expect(calc.notes.some((n) => /выписк/i.test(n))).toBe(false)
    expect(calc.notes.some((n) => /кассовым методом/i.test(n))).toBe(true)
  })

  it('добавление выписки не меняет налоговую базу', () => {
    const withBank = [
      ...marketplaceOnly,
      op({
        id: 'payout-1',
        source: 'tochka',
        sourceType: 'bank_statement',
        flow: 'marketplace_payout',
        date: '2026-03-25',
        cashDate: '2026-03-25',
        cashDateBasis: 'payout',
        revenue: 400_000,
      }),
    ]
    const before = calcTax(store(), filterPeriod(marketplaceOnly, yearPeriod(2026), 'cash'), 2026)
    const after = calcTax(store(), filterPeriod(withBank, yearPeriod(2026), 'cash'), 2026)
    expect(after.revenue).toBe(before.revenue)
  })
})

describe('предупреждения в summary', () => {
  it('называет операции маркетплейсов без даты оплаты и не прячет неопределённость', () => {
    const ozon = op({
      sourceType: 'marketplace_api',
      date: '2026-12-28',
      cashDate: '2026-12-28',
      cashDateBasis: 'report',
    })
    const calc = calcTax(store(), [ozon], 2026)
    const note = calc.notes.find((n) => n.includes('не отдал ни дату оплаты'))
    expect(note).toBeDefined()
    expect(note).toContain('декабрь и январь')
  })

  it('молчит, когда у всех операций маркетплейсов есть дата оплаты', () => {
    const yandex = op({
      source: 'yandex',
      marketplace: 'yandex',
      sourceType: 'marketplace_api',
      date: '2026-12-28',
      cashDate: '2026-12-27',
      cashDateBasis: 'payment',
    })
    const calc = calcTax(store(), [yandex], 2026)
    expect(calc.notes.some((n) => n.includes('не отдал ни дату оплаты'))).toBe(false)
    expect(calc.notes.some((n) => n.includes('Кассовый метод сдвинул'))).toBe(true)
  })

  it('не предупреждает про ручной ввод: введённая дата и есть дата получения денег', () => {
    const manual = op({ source: 'retail', marketplace: undefined, sourceType: 'manual' })
    const calc = calcTax(store(), [manual], 2026)
    expect(calc.notes.some((n) => n.includes('не отдал ни дату оплаты'))).toBe(false)
  })

  it('cashBasisBreakdown считает только выручку и отделяет маркетплейсы', () => {
    const breakdown = cashBasisBreakdown([
      op({ sourceType: 'marketplace_api', cashDate: '2026-06-14', cashDateBasis: 'payment' }),
      op({ id: 'op-2', sourceType: 'marketplace_api', cashDateBasis: 'report' }),
      op({ id: 'op-3', sourceType: 'manual', cashDateBasis: 'report' }),
      op({ id: 'op-4', flow: 'marketplace_payout', sourceType: 'bank_statement' }),
    ])
    expect(breakdown.shifted).toBe(1)
    expect(breakdown.marketplaceTotal).toBe(2)
    expect(breakdown.marketplaceWithoutCashDate).toBe(1)
    expect(breakdown.byBasis.get('payment')).toBe(1)
  })
})

describe('отчёт о выручке', () => {
  const shifted = op({
    date: '2027-01-04',
    cashDate: '2026-12-29',
    cashDateBasis: 'payment',
    revenue: 250_000,
    sourceType: 'marketplace_api',
  })

  it('по умолчанию считает по дате признания — сходится с налоговой базой', () => {
    const report = buildRevenueReport([shifted], yearPeriod(2026))
    expect(report.total).toBe(250_000)
    expect(report.byMonth.find((m) => m.month === '2026-12')?.total).toBe(250_000)
  })

  it('по явному отчётному базису оставляет операцию в 2027 году', () => {
    const report = buildRevenueReport([shifted], yearPeriod(2026), { basis: 'accrual' })
    expect(report.total).toBe(0)
  })

  it('предупреждает, что для сверки с кабинетом нужна дата реализации', () => {
    const report = buildRevenueReport([shifted], yearPeriod(2026))
    expect(report.warnings.some((w) => w.includes('дате признания дохода'))).toBe(true)
  })
})
