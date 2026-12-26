import { describe, expect, it } from 'vitest'
import { DayBucket } from './marketplaces.mjs'

describe('DayBucket: две даты', () => {
  it('без даты признания подставляет отчётную дату и базис report', () => {
    const bucket = new DayBucket()
    bucket.add({ date: '2026-12-28' }, { revenue: 1000, commission: -100 })
    expect(bucket.toArray('API: ozon')).toEqual([
      {
        date: '2026-12-28',
        cashDate: '2026-12-28',
        cashDateBasis: 'report',
        revenue: 1000,
        commission: 100,
        logistics: 0,
        ads: 0,
        otherExpenses: 0,
        note: 'API: ozon',
      },
    ])
  })

  it('сохраняет обе даты, когда источник отдал дату оплаты', () => {
    const bucket = new DayBucket()
    bucket.add(
      { date: '2027-01-05', cashDate: '2026-12-30', cashDateBasis: 'payment' },
      { revenue: 500 },
    )
    const [row] = bucket.toArray('API: yandex')
    expect(row.date).toBe('2027-01-05')
    expect(row.cashDate).toBe('2026-12-30')
    expect(row.cashDateBasis).toBe('payment')
  })

  it('не слепляет один отчётный день с разными датами признания', () => {
    const bucket = new DayBucket()
    bucket.add(
      { date: '2027-01-05', cashDate: '2026-12-30', cashDateBasis: 'payment' },
      { revenue: 100 },
    )
    bucket.add(
      { date: '2027-01-05', cashDate: '2027-01-02', cashDateBasis: 'payment' },
      { revenue: 200 },
    )
    const rows = bucket.toArray('API: yandex')
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => [r.cashDate, r.revenue])).toEqual([
      ['2026-12-30', 100],
      ['2027-01-02', 200],
    ])
  })

  it('складывает строки с одинаковой парой дат', () => {
    const bucket = new DayBucket()
    bucket.add(
      { date: '2026-05-01', cashDate: '2026-04-29', cashDateBasis: 'sale' },
      { revenue: 10 },
    )
    bucket.add(
      { date: '2026-05-01', cashDate: '2026-04-29', cashDateBasis: 'sale' },
      { revenue: 15 },
    )
    const rows = bucket.toArray('API: wb')
    expect(rows).toHaveLength(1)
    expect(rows[0].revenue).toBe(25)
  })

  it('игнорирует нераспознанную дату признания и остаётся на отчётной', () => {
    const bucket = new DayBucket()
    bucket.add({ date: '2026-05-01', cashDate: 'не дата', cashDateBasis: 'sale' }, { revenue: 10 })
    const [row] = bucket.toArray('API: wb')
    expect(row.cashDate).toBe('2026-05-01')
    expect(row.cashDateBasis).toBe('report')
  })

  it('понимает формат ДД.ММ.ГГГГ в обеих датах', () => {
    const bucket = new DayBucket()
    bucket.add(
      { date: '05.01.2027', cashDate: '30.12.2026', cashDateBasis: 'payment' },
      { revenue: 1 },
    )
    const [row] = bucket.toArray('API: yandex')
    expect(row.date).toBe('2027-01-05')
    expect(row.cashDate).toBe('2026-12-30')
  })
})
