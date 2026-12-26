import type { Operation, Store } from '@/types'
import {
  LATEST_KNOWN_TAX_YEAR,
  calcInsuranceForYear,
  filterPeriod,
  resolveTaxRules,
  sumOps,
} from './tax'

/** Расчёт налогов на уровне ИП, а не отдельной торговой точки. */
export type InsuranceAllocation = 'proportional' | 'usn' | 'psn'

export interface OrganizationTaxLine {
  storeId: string
  storeName: string
  regime: Store['regime']
  revenue: number
  grossTax: number
  insuranceDeduction: number
  taxAfterInsurance: number
  notes: string[]
}

export interface OrganizationTaxSummary {
  organizationId: string
  periodFrom: string
  periodTo: string
  revenue: number
  fixedInsurance: number
  additionalInsurance: number
  totalInsurance: number
  insuranceAllocation: InsuranceAllocation
  lines: OrganizationTaxLine[]
  taxBeforeInsurance: number
  insuranceUsed: number
  taxAfterInsurance: number
  remainingInsurance: number
  /** Например, предупреждение, что налоговые параметры года периода ещё не заведены. */
  notes: string[]
}

const eligible = (store: Store) => store.regime === 'usn6' || store.regime === 'psn'

function grossTax(store: Store, ops: Operation[]) {
  const revenue = Math.max(0, sumOps(ops).revenue)
  if (store.regime === 'usn6') return revenue * ((store.usnIncomeRate ?? 6) / 100)
  if (store.regime === 'psn') return Math.max(0, store.patentCost ?? 0)
  return 0
}

function allocateInsurance(
  stores: Store[],
  ops: Operation[],
  totalInsurance: number,
  allocation: InsuranceAllocation,
) {
  const candidates = stores.filter(eligible)
  if (!candidates.length || totalInsurance <= 0) return new Map<string, number>()

  if (allocation === 'usn') {
    const store = candidates.find((s) => s.regime === 'usn6')
    return new Map(store ? [[store.id, totalInsurance]] : [])
  }
  if (allocation === 'psn') {
    const store = candidates.find((s) => s.regime === 'psn')
    return new Map(store ? [[store.id, totalInsurance]] : [])
  }

  const revenues = candidates.map((store) => ({
    store,
    revenue: sumOps(ops.filter((op) => op.storeId === store.id)).revenue,
  }))
  const totalRevenue = revenues.reduce((sum, item) => sum + Math.max(0, item.revenue), 0)
  if (totalRevenue <= 0) return new Map<string, number>()

  const result = new Map<string, number>()
  let allocated = 0
  revenues.forEach((item, index) => {
    const amount =
      index === revenues.length - 1
        ? Math.max(0, totalInsurance - allocated)
        : Math.round(((totalInsurance * Math.max(0, item.revenue)) / totalRevenue) * 100) / 100
    allocated += amount
    result.set(item.store.id, amount)
  })
  return result
}

/**
 * Общий расчёт обязательств одного ИП.
 * Фиксированные взносы и дополнительный 1% создаются один раз на ИП,
 * затем вычет распределяется между ПСН и УСН.
 */
export function calcOrganizationTax(
  organizationId: string,
  stores: Store[],
  operations: Operation[],
  from: string,
  to: string,
  allocation: InsuranceAllocation = 'proportional',
): OrganizationTaxSummary {
  const orgStores = stores.filter((store) => store.organizationId === organizationId)
  const ids = new Set(orgStores.map((store) => store.id))
  // Налог ИП — кассовый метод: период отбирается по дате признания дохода.
  const orgOps = filterPeriod(
    operations.filter((op) => ids.has(op.storeId)),
    { from, to },
    'cash',
  )
  const revenue = orgOps.reduce((sum, op) => sum + Math.max(0, op.revenue), 0)

  const usnRevenue = orgStores
    .filter((store) => store.regime === 'usn6' || store.regime === 'usn15')
    .reduce((sum, store) => sum + sumOps(orgOps.filter((op) => op.storeId === store.id)).revenue, 0)
  const psnPotential = orgStores
    .filter((store) => store.regime === 'psn')
    .reduce((sum, store) => sum + Math.max(0, store.patentPotentialIncome ?? 0), 0)

  const periodYear = Number(from.slice(0, 4))
  const resolvedRules = resolveTaxRules(
    Number.isFinite(periodYear) ? periodYear : LATEST_KNOWN_TAX_YEAR,
  )
  const insurance = calcInsuranceForYear(usnRevenue + psnPotential, resolvedRules.year)
  const allocated = allocateInsurance(orgStores, orgOps, insurance.total, allocation)
  const orgNotes: string[] = resolvedRules.isFallback
    ? [
        `Официальные налоговые параметры на ${resolvedRules.requestedYear} год ещё не добавлены — ` +
          `страховые взносы посчитаны по правилам ${resolvedRules.year} года как приближение.`,
      ]
    : []

  // Пропорциональное распределение взносов между УСН и ПСН делится по
  // ФАКТИЧЕСКОЙ выручке каждой точки, а база дополнительного 1% считается по
  // ПОТЕНЦИАЛЬНОМУ доходу патента. Это два разных показателя, и так и должно
  // быть. Но если по патентной точке операции не введены, её фактическая
  // выручка равна нулю, и «пропорциональное» распределение молча отдаёт весь
  // вычет на УСН — то есть ведёт себя как allocation === 'usn', но под другим
  // названием. Молчать об этом нельзя: аванс по УСН выходит заниженным, а
  // патент при этом платится целиком.
  if (allocation === 'proportional') {
    const silentlyAllOnUsn = orgStores.filter(
      (store) =>
        store.regime === 'psn' &&
        ((store.patentPotentialIncome ?? 0) > 0 || (store.patentCost ?? 0) > 0) &&
        sumOps(orgOps.filter((op) => op.storeId === store.id)).revenue <= 0,
    )
    if (silentlyAllOnUsn.length && insurance.total > 0) {
      orgNotes.push(
        'Пропорциональное распределение страховых взносов невозможно посчитать: ' +
          `по патентным точкам (${silentlyAllOnUsn.map((s) => s.name).join(', ')}) ` +
          'не введена фактическая выручка за период, поэтому весь вычет отнесён на УСН. ' +
          'Введите выручку розницы либо выберите распределение вручную — иначе аванс ' +
          'по УСН занижен, а патент платится полностью.',
      )
    }
  }

  const lines = orgStores.map((store) => {
    const storeOps = orgOps.filter((op) => op.storeId === store.id)
    const gross = grossTax(store, storeOps)
    const requested = allocated.get(store.id) ?? 0
    const deduction = store.hasEmployees
      ? Math.min(requested, gross * 0.5)
      : Math.min(requested, gross)
    const notes: string[] = []

    if (eligible(store) && !store.hasEmployees) {
      notes.push('ИП без работников: страховые взносы могут уменьшать налог без ограничения 50%.')
    }
    if (eligible(store)) notes.push(`Распределение страховых взносов: ${allocation}.`)
    if (store.hasEmployees && eligible(store))
      notes.push('При наличии работников учтено ограничение 50%.')
    if (requested > deduction)
      notes.push('Часть выделенных взносов не использована из-за недостаточной суммы налога.')

    return {
      storeId: store.id,
      storeName: store.name,
      regime: store.regime,
      revenue: sumOps(storeOps).revenue,
      grossTax: gross,
      insuranceDeduction: deduction,
      taxAfterInsurance: Math.max(0, gross - deduction),
      notes,
    }
  })

  const taxBeforeInsurance = lines.reduce((sum, line) => sum + line.grossTax, 0)
  const insuranceUsed = lines.reduce((sum, line) => sum + line.insuranceDeduction, 0)

  return {
    organizationId,
    periodFrom: from,
    periodTo: to,
    revenue,
    fixedInsurance: insurance.fixed,
    additionalInsurance: insurance.additional,
    totalInsurance: insurance.total,
    insuranceAllocation: allocation,
    lines,
    taxBeforeInsurance,
    insuranceUsed,
    taxAfterInsurance: Math.max(0, taxBeforeInsurance - insuranceUsed),
    remainingInsurance: Math.max(0, insurance.total - insuranceUsed),
    notes: orgNotes,
  }
}

export function organizationInsuranceHint(
  revenueBase: number,
  year: number = LATEST_KNOWN_TAX_YEAR,
) {
  const resolved = resolveTaxRules(year)
  const insurance = calcInsuranceForYear(revenueBase, resolved.year)
  return {
    threshold: resolved.rules.insuranceAdditionalThreshold,
    additionalBase: insurance.additionalBase,
    additional: insurance.additional,
    total: insurance.total,
  }
}
