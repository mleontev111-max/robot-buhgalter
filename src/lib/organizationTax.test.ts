import { describe, expect, it } from 'vitest'
import type { Operation, Store } from '@/types'
import { calcOrganizationTax } from './organizationTax'

const stores: Store[] = [
  {
    id: 'usn',
    name: 'Маркетплейсы',
    organizationId: 'ip-1',
    regime: 'usn6',
    usnIncomeRate: 6,
    insurancePremiums: 0,
    hasEmployees: false,
  },
  {
    id: 'psn',
    name: 'Розница',
    organizationId: 'ip-1',
    regime: 'psn',
    patentCost: 80_000,
    patentPotentialIncome: 1_000_000,
    insurancePremiums: 0,
    hasEmployees: false,
  },
]

const operations: Operation[] = [
  {
    id: 'sale',
    storeId: 'usn',
    marketplace: 'ozon',
    date: '2026-05-01',
    revenue: 2_000_000,
    commission: 0,
    logistics: 0,
    ads: 0,
    otherExpenses: 0,
  },
]

describe('совмещение ПСН и УСН на уровне Organization', () => {
  it('начисляет фиксированные взносы один раз на ИП и распределяет их без дублирования', () => {
    const result = calcOrganizationTax(
      'ip-1',
      stores,
      operations,
      '2026-01-01',
      '2026-12-31',
      'usn',
    )

    expect(result.fixedInsurance).toBe(57_390)
    expect(result.additionalInsurance).toBe(27_000)
    expect(result.totalInsurance).toBe(84_390)
    expect(result.taxBeforeInsurance).toBe(200_000)
    expect(result.insuranceUsed).toBe(84_390)
    expect(result.taxAfterInsurance).toBe(115_610)
    expect(result.lines.find((line) => line.storeId === 'usn')?.insuranceDeduction).toBe(84_390)
    expect(result.lines.find((line) => line.storeId === 'psn')?.insuranceDeduction).toBe(0)
  })

  it('может направить единый вычет на патент', () => {
    const result = calcOrganizationTax(
      'ip-1',
      stores,
      operations,
      '2026-01-01',
      '2026-12-31',
      'psn',
    )

    expect(result.insuranceUsed).toBe(80_000)
    expect(result.remainingInsurance).toBe(4_390)
    expect(result.lines.find((line) => line.storeId === 'psn')?.taxAfterInsurance).toBe(0)
    expect(result.lines.find((line) => line.storeId === 'usn')?.taxAfterInsurance).toBe(120_000)
  })

  it('для периода в году без заведённых правил считает по последнему известному году и предупреждает', () => {
    // Те же операции, но датированы годом, для которого правила ещё не заведены —
    // чтобы страховая база (доход в периоде) совпадала с известным годом 1-в-1.
    const operations2027 = operations.map((op) => ({ ...op, date: '2027-05-01' }))

    const known = calcOrganizationTax('ip-1', stores, operations, '2026-01-01', '2026-12-31', 'usn')
    const fallback = calcOrganizationTax(
      'ip-1',
      stores,
      operations2027,
      '2027-01-01',
      '2027-12-31',
      'usn',
    )

    expect(fallback.totalInsurance).toBe(known.totalInsurance)
    expect(fallback.notes.some((n) => n.includes('2027') && n.includes('ещё не добавлены'))).toBe(
      true,
    )
    expect(known.notes).toEqual([])
  })
})

describe('кассовый метод на уровне Organization', () => {
  it('отбирает период по дате признания дохода, а не по дате отчёта', () => {
    // Продажа декабря 2026, которую маркетплейс показал в январском отчёте.
    const shifted: Operation[] = [
      { ...operations[0], date: '2027-01-05', cashDate: '2026-12-30', cashDateBasis: 'payment' },
    ]
    const y2026 = calcOrganizationTax('ip-1', stores, shifted, '2026-01-01', '2026-12-31')
    const y2027 = calcOrganizationTax('ip-1', stores, shifted, '2027-01-01', '2027-12-31')
    expect(y2026.revenue).toBe(2_000_000)
    expect(y2027.revenue).toBe(0)
  })

  it('совмещение ПСН и УСН: сдвиг даты не ломает распределение взносов', () => {
    const shifted: Operation[] = [
      { ...operations[0], date: '2027-01-05', cashDate: '2026-12-30', cashDateBasis: 'payment' },
    ]
    const result = calcOrganizationTax('ip-1', stores, shifted, '2026-01-01', '2026-12-31')
    // Фиксированная часть по-прежнему начисляется один раз на ИП.
    expect(result.fixedInsurance).toBe(57_390)
    expect(result.insuranceUsed).toBeLessThanOrEqual(result.totalInsurance)
    // Весь вычет уходит на УСН, и приложение об этом честно предупреждает:
    // по патентной точке фактической выручки за период нет.
    expect(result.notes.some((n) => n.includes('Пропорциональное распределение'))).toBe(true)
  })
})

describe('пропорциональное распределение взносов при отсутствии выручки по патенту', () => {
  const stores: Store[] = [
    {
      id: 'mp',
      name: 'Маркетплейсы',
      organizationId: 'org',
      regime: 'usn6',
      usnIncomeRate: 6,
      insurancePremiums: 0,
      hasEmployees: false,
    },
    {
      id: 'shop',
      name: 'Розничный магазин',
      organizationId: 'org',
      regime: 'psn',
      patentPotentialIncome: 1_827_492,
      patentCost: 109_650,
      insurancePremiums: 0,
      hasEmployees: false,
    },
  ]
  const mpOp: Operation = {
    id: 'o1',
    storeId: 'mp',
    marketplace: 'ozon',
    date: '2026-09-30',
    revenue: 10_862_676,
    commission: 0,
    logistics: 0,
    ads: 0,
    otherExpenses: 0,
  }

  it('предупреждает, что весь вычет ушёл на УСН, когда выручка розницы не введена', () => {
    const s = calcOrganizationTax('org', stores, [mpOp], '2026-01-01', '2026-09-30')
    const usn = s.lines.find((l) => l.regime === 'usn6')!
    // фактическое поведение: весь вычет на УСН
    expect(usn.insuranceDeduction).toBeCloseTo(s.totalInsurance, 2)
    // и об этом сказано вслух
    expect(s.notes.join(' ')).toContain('Пропорциональное распределение')
    expect(s.notes.join(' ')).toContain('Розничный магазин')
  })

  it('не предупреждает, когда выручка розницы введена', () => {
    const shopOp: Operation = { ...mpOp, id: 'o2', storeId: 'shop', revenue: 2_400_000 }
    const s = calcOrganizationTax('org', stores, [mpOp, shopOp], '2026-01-01', '2026-09-30')
    const usn = s.lines.find((l) => l.regime === 'usn6')!
    expect(usn.insuranceDeduction).toBeLessThan(s.totalInsurance)
    expect(s.notes.join(' ')).not.toContain('Пропорциональное распределение')
  })

  it('база дополнительного 1% берёт потенциальный доход патента, а не фактический', () => {
    const s = calcOrganizationTax('org', stores, [mpOp], '2026-01-01', '2026-09-30')
    // (10 862 676 + 1 827 492 - 300 000) x 1% + 57 390
    expect(s.totalInsurance).toBeCloseTo(181_291.68, 2)
  })
})

describe('привязка точки к организации', () => {
  it('без привязки точка выпадает из расчёта молча — именно поэтому интерфейс об этом предупреждает', () => {
    const detached = stores.map((store) => ({ ...store, organizationId: undefined }))
    const result = calcOrganizationTax('ip-1', detached, operations, '2026-01-01', '2026-12-31')
    // Ни ошибки, ни предупреждения от расчёта: просто пустой результат. Для
    // пользователя это выглядит как «ещё не посчиталось», а не как потерянная
    // привязка, поэтому предупредить обязан интерфейс.
    expect(result.lines).toHaveLength(0)
    expect(result.revenue).toBe(0)
    // Взносы при этом начисляются: фиксированная часть платится независимо от
    // выручки. То есть расчёт показывает обязательство без единой строки
    // налога — состояние, которое ничем себя не выдаёт, кроме пустоты.
    expect(result.fixedInsurance).toBeGreaterThan(0)
  })

  it('один ИП двумя организациями начисляет фиксированные взносы дважды', () => {
    const asOneIp = calcOrganizationTax('ip-1', stores, operations, '2026-01-01', '2026-12-31')

    // Та же самая деятельность, но разнесённая по двум «организациям» с одним
    // ИНН — так выглядит ошибка, если завести себя как двух ИП.
    const splitStores: Store[] = [
      { ...stores[0], organizationId: 'ip-usn' },
      { ...stores[1], organizationId: 'ip-psn' },
    ]
    const usnOnly = calcOrganizationTax(
      'ip-usn',
      splitStores,
      operations,
      '2026-01-01',
      '2026-12-31',
    )
    const psnOnly = calcOrganizationTax(
      'ip-psn',
      splitStores,
      operations,
      '2026-01-01',
      '2026-12-31',
    )

    // Фиксированная часть взносов платится один раз на ИП. Разделение
    // начисляет её каждой «организации», и суммарный вычет оказывается больше
    // настоящего — то есть налог занижен.
    expect(usnOnly.fixedInsurance + psnOnly.fixedInsurance).toBeGreaterThan(asOneIp.fixedInsurance)
  })
})
