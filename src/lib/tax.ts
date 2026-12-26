import type { CashDateBasis, Operation, Store, TaxRegime, VatMode } from '@/types'

export const REGIME_LABELS: Record<TaxRegime, string> = {
  usn6: 'УСН «Доходы»',
  usn15: 'УСН «Доходы − расходы»',
  npd: 'НПД (самозанятый)',
  psn: 'Патент (ПСН)',
  osno: 'ОСНО',
}

export interface TaxYearRules {
  insuranceFixed: number
  insuranceAdditionalThreshold: number
  insuranceAdditionalRate: number
  insuranceAdditionalMax: number
  usnVatExemptionThreshold: number
  usnVat5Upper: number
  usnVat7Upper: number
  usnVatPriorYear5Upper: number
  usnVatPriorYear7Upper: number
  vatGeneral: number
  vatSpecial5: number
  vatSpecial7: number
  usnDefaultIncomeRate: number
  usnDefaultProfitRate: number
  usnMinimumTaxRate: number
}

/**
 * Реестр федеральных налоговых параметров РФ по годам.
 * Пока подтверждён только 2026 год. Когда появятся официальные параметры
 * следующего года (взносы, пороги НДС при УСН, ставки), добавьте новую
 * запись сюда по ключу-году — остальной код ничего не нужно менять,
 * он сам подхватит новый год через resolveTaxRules().
 */
export const TAX_RULES_BY_YEAR: Record<number, TaxYearRules> = {
  2026: {
    insuranceFixed: 57_390,
    insuranceAdditionalThreshold: 300_000,
    insuranceAdditionalRate: 0.01,
    insuranceAdditionalMax: 321_818,
    usnVatExemptionThreshold: 20_000_000,
    usnVat5Upper: 272_500_000,
    usnVat7Upper: 490_500_000,
    usnVatPriorYear5Upper: 250_000_000,
    usnVatPriorYear7Upper: 450_000_000,
    vatGeneral: 0.22,
    vatSpecial5: 0.05,
    vatSpecial7: 0.07,
    usnDefaultIncomeRate: 0.06,
    usnDefaultProfitRate: 0.15,
    usnMinimumTaxRate: 0.01,
  },
}

const KNOWN_TAX_YEARS = Object.keys(TAX_RULES_BY_YEAR)
  .map(Number)
  .sort((a, b) => a - b)

/** Последний год, для которого в приложении заведены официальные параметры. */
export const LATEST_KNOWN_TAX_YEAR = KNOWN_TAX_YEARS[KNOWN_TAX_YEARS.length - 1]

/** Совместимость со старым кодом/тестами: параметры текущего 2026 года напрямую. */
export const TAX_2026 = TAX_RULES_BY_YEAR[2026]

export interface ResolvedTaxRules {
  /** Год, чьи параметры реально применены. */
  year: number
  /** Год, который запросил вызывающий код. */
  requestedYear: number
  rules: TaxYearRules
  /** true — для requestedYear ещё нет параметров, взят последний известный год. */
  isFallback: boolean
}

/**
 * Возвращает налоговые параметры для года. Если для запрошенного года
 * правила ещё не заведены (например, наступил следующий год, а актуальные
 * ставки в приложение ещё не добавлены), используются параметры последнего
 * известного года — но результат явно помечается isFallback: true, чтобы
 * вызывающий код мог предупредить пользователя, а не тихо посчитать
 * по устаревшим/неподтверждённым цифрам.
 */
export function resolveTaxRules(year: number): ResolvedTaxRules {
  const rules = TAX_RULES_BY_YEAR[year]
  if (rules) return { year, requestedYear: year, rules, isFallback: false }
  return {
    year: LATEST_KNOWN_TAX_YEAR,
    requestedYear: year,
    rules: TAX_RULES_BY_YEAR[LATEST_KNOWN_TAX_YEAR],
    isFallback: true,
  }
}

export interface Period {
  from: string
  to: string
  label: string
}
export interface InsuranceBreakdown {
  fixed: number
  additional: number
  total: number
  additionalBase: number
}
export interface TaxBreakdown {
  storeId: string
  storeName: string
  regime: TaxRegime
  regimeLabel: string
  revenue: number
  expenses: number
  commission: number
  logistics: number
  ads: number
  otherExpenses: number
  taxBase: number
  taxGross: number
  deduction: number
  taxDue: number
  totalTaxDue: number
  minTax?: number
  effectiveRate: number
  insurance: InsuranceBreakdown
  vat: number
  vatRate?: number
  vatMode?: VatMode
  notes: string[]
}

/**
 * По какой дате операция отбирается в период.
 *
 * 'cash' — дата признания дохода (кассовый метод УСН, п. 1 ст. 346.17 НК).
 * 'accrual' — дата реализации: НДС (ст. 167 НК), сверка с отчётом источника,
 *   покрытие периода данными и замена ранее выгруженных операций при
 *   повторной синхронизации. В этих случаях отчётная дата — единственно
 *   верная, и подменять её датой признания нельзя.
 *
 * Умолчания у параметра нет сознательно: вызывающий код обязан назвать
 * базис, иначе выбор даты снова станет молчаливым.
 */
export type RecognitionBasis = 'accrual' | 'cash'

/**
 * Единственное место, где решается, какая дата у операции считается её датой
 * для целей отбора в период. Операция без `cashDate` даёт `date` — ровно то
 * же поведение, что было до появления кассового базиса.
 */
export const recognitionDate = (op: Operation, basis: RecognitionBasis): string =>
  basis === 'cash' ? (op.cashDate ?? op.date) : op.date

export const inPeriod = (op: Operation, p: Period, basis: RecognitionBasis) => {
  const date = recognitionDate(op, basis)
  return date >= p.from && date <= p.to
}

/** Отбор операций в период. Единственная воронка дат — как `sumOps` для `flow`. */
export function filterPeriod<T extends Operation>(
  ops: T[],
  period: { from: string; to: string },
  basis: RecognitionBasis,
): T[] {
  return ops.filter((op) => {
    const date = recognitionDate(op, basis)
    return date >= period.from && date <= period.to
  })
}

/**
 * Сколько операций в выборке признаются не по дате отчёта, и по каким
 * базисам. Нужно, чтобы расхождение было видно цифрой в summary, а не
 * угадывалось по итогу.
 */
export function cashBasisBreakdown(ops: Operation[]) {
  const byBasis = new Map<CashDateBasis, number>()
  let shifted = 0
  let marketplaceTotal = 0
  let marketplaceWithoutCashDate = 0
  for (const op of ops) {
    if ((op.flow ?? 'revenue') !== 'revenue') continue
    const basis = op.cashDateBasis ?? 'report'
    byBasis.set(basis, (byBasis.get(basis) ?? 0) + 1)
    if ((op.cashDate ?? op.date) !== op.date) shifted += 1
    // Для ручного ввода и розницы введённая дата и есть дата получения денег,
    // поэтому «нет даты оплаты» — проблема только выгрузок маркетплейсов.
    if (op.sourceType === 'marketplace_api') {
      marketplaceTotal += 1
      if (basis === 'report') marketplaceWithoutCashDate += 1
    }
  }
  return { shifted, byBasis, marketplaceTotal, marketplaceWithoutCashDate }
}

/**
 * Суммирует деньги операций.
 *
 * В выборку попадают только операции выручки. Это защита от двойного счёта:
 * после подключения банка в `operations` появляются и выплаты маркетплейсов
 * на расчётный счёт (`flow: 'marketplace_payout'`), и переводы между своими
 * счетами. Эти деньги уже посчитаны как выручка по отчёту маркетплейса, и
 * если бы они суммировались здесь, налоговая база выросла бы вдвое.
 *
 * Операции без `flow` — это записи, созданные до появления банков; они
 * всегда были выручкой, поэтому считаются ею и дальше.
 */
export function sumOps(ops: Operation[]) {
  return ops
    .filter((o) => (o.flow ?? 'revenue') === 'revenue')
    .reduce(
      (acc, o) => ({
        revenue: acc.revenue + o.revenue,
        commission: acc.commission + o.commission,
        logistics: acc.logistics + o.logistics,
        ads: acc.ads + o.ads,
        otherExpenses: acc.otherExpenses + o.otherExpenses,
      }),
      { revenue: 0, commission: 0, logistics: 0, ads: 0, otherExpenses: 0 },
    )
}

/**
 * Дополнительный 1% в 2026 году зависит от режима:
 * УСН 6% — все учитываемые доходы;
 * УСН 15% — доходы минус учитываемые расходы;
 * ПСН — потенциально возможный доход из патента.
 *
 * Важно: фиксированные 57 390 ₽ являются взносом самого ИП и должны
 * учитываться один раз на налогоплательщика, а не по каждой торговой точке.
 * Поэтому для ИП, совмещающего ПСН и УСН, окончательное распределение
 * страховых взносов выполняется на уровне OrganizationTaxSummary.
 */
function calcInsuranceWithRules(additionalBasis: number, rules: TaxYearRules): InsuranceBreakdown {
  const base = Math.max(0, additionalBasis)
  const additionalBase = Math.max(0, base - rules.insuranceAdditionalThreshold)
  const additional = Math.min(
    additionalBase * rules.insuranceAdditionalRate,
    rules.insuranceAdditionalMax,
  )
  return {
    fixed: rules.insuranceFixed,
    additional,
    total: rules.insuranceFixed + additional,
    additionalBase,
  }
}

/** То же самое, что calcInsuranceWithRules, но по году — резолвит правила сама
 * (с честным фоллбеком на последний известный год, если запрошенный ещё не заведён). */
export function calcInsuranceForYear(additionalBasis: number, year: number): InsuranceBreakdown {
  return calcInsuranceWithRules(additionalBasis, resolveTaxRules(year).rules)
}

export function calcInsurance2026(additionalBasis: number): InsuranceBreakdown {
  return calcInsuranceForYear(additionalBasis, 2026)
}

function resolveVatMode(store: Store, revenue: number, rules: TaxYearRules): VatMode {
  if (store.vatMode && store.vatMode !== 'auto') return store.vatMode

  // Сначала учитываем доход предыдущего года. Если его нет, используем
  // текущий год как ориентир и помечаем расчёт как предварительный.
  const prior = store.priorYearRevenue
  if (prior != null) {
    if (prior <= rules.usnVatExemptionThreshold) {
      if (revenue <= rules.usnVatExemptionThreshold) return 'exempt'
      if (revenue <= rules.usnVat5Upper) return 'vat5'
      if (revenue <= rules.usnVat7Upper) return 'vat7'
      return 'vat22'
    }
    if (prior <= rules.usnVatPriorYear5Upper) return 'vat5'
    if (prior <= rules.usnVatPriorYear7Upper) return 'vat7'
    return 'vat22'
  }

  if (revenue <= rules.usnVatExemptionThreshold) return 'exempt'
  if (revenue <= rules.usnVat5Upper) return 'vat5'
  if (revenue <= rules.usnVat7Upper) return 'vat7'
  return 'vat22'
}

export function calcUsnVat(store: Store, revenue: number, year: number = LATEST_KNOWN_TAX_YEAR) {
  const rules = resolveTaxRules(year).rules
  const mode = resolveVatMode(store, revenue, rules)
  if (store.regime !== 'usn6' && store.regime !== 'usn15')
    return { mode: 'exempt' as VatMode, rate: 0, vat: 0 }
  if (mode === 'exempt') return { mode, rate: 0, vat: 0 }
  if (mode === 'vat5') return { mode, rate: 0.05, vat: (revenue * 0.05) / 1.05 }
  if (mode === 'vat7') return { mode, rate: 0.07, vat: (revenue * 0.07) / 1.07 }
  return { mode: 'vat22' as VatMode, rate: 0.22, vat: (revenue * 0.22) / 1.22 }
}

/** Прогрессивный НДФЛ 2026 для предпринимательского дохода ИП на ОСНО. */
export function calcIpNdfl2026(base: number) {
  const b = Math.max(0, base)
  if (b <= 2_400_000) return b * 0.13
  if (b <= 5_000_000) return 312_000 + (b - 2_400_000) * 0.15
  if (b <= 20_000_000) return 702_000 + (b - 5_000_000) * 0.18
  if (b <= 50_000_000) return 3_402_000 + (b - 20_000_000) * 0.2
  return 9_402_000 + (b - 50_000_000) * 0.22
}

/** Реестр формул прогрессивного НДФЛ ИП на ОСНО по годам — по аналогии с
 * TAX_RULES_BY_YEAR. Пока известна только формула 2026 года. */
const NDFL_CALCULATORS: Record<number, (base: number) => number> = {
  2026: calcIpNdfl2026,
}

function calcIpNdflForYear(base: number, year: number) {
  const calc = NDFL_CALCULATORS[year]
  if (calc) return { amount: calc(base), appliedYear: year, isFallback: false }
  return { amount: calcIpNdfl2026(base), appliedYear: 2026, isFallback: true }
}

export function calcTax(
  store: Store,
  ops: Operation[],
  year: number = LATEST_KNOWN_TAX_YEAR,
): TaxBreakdown {
  const { rules, requestedYear, isFallback } = resolveTaxRules(year)
  const s = sumOps(ops)
  const marketplaceExpenses = s.commission + s.logistics + s.ads + s.otherExpenses
  const notes: string[] = []
  if (isFallback) {
    notes.push(
      `Официальные налоговые параметры на ${requestedYear} год ещё не добавлены в приложение — ` +
        `расчёт выполнен по правилам ${LATEST_KNOWN_TAX_YEAR} года как приближение. Сверьте цифры вручную ближе к сроку уплаты.`,
    )
  }
  const revenue = Math.max(0, s.revenue)

  if (store.regime === 'usn6' || store.regime === 'usn15') {
    const cash = cashBasisBreakdown(ops)
    notes.push(
      'Дата дохода по УСН определена кассовым методом (п. 1 ст. 346.17 НК): по дате оплаты ' +
        'покупателем, если источник её отдаёт, иначе по дате продажи, иначе по дате отчёта. ' +
        'Дата выплаты на расчётный счёт в качестве даты дохода НЕ используется — по разъяснениям ' +
        'Минфина доход возникает, когда у продавца появляется право распоряжаться деньгами.',
    )
    if (cash.shifted > 0) {
      notes.push(
        `Кассовый метод сдвинул дату признания у ${cash.shifted} из ${ops.length} операций ` +
          'относительно даты реализации.',
      )
    }
    if (cash.marketplaceWithoutCashDate > 0) {
      notes.push(
        `У ${cash.marketplaceWithoutCashDate} из ${cash.marketplaceTotal} операций маркетплейсов ` +
          'источник не отдал ни дату оплаты покупателем, ни дату продажи, поэтому доход признан ' +
          'по дате отчёта. На стыке года и кварталов это может сдвинуть выручку в соседний ' +
          'период — декабрь и январь стоит сверить вручную по отчёту маркетплейса.',
      )
    }
  }

  // Для 1% определяем базу в соответствии с режимом.
  const insuranceBasis =
    store.regime === 'usn15'
      ? Math.max(0, revenue - marketplaceExpenses)
      : store.regime === 'psn'
        ? Math.max(0, store.patentPotentialIncome ?? 0)
        : revenue
  const autoInsurance = calcInsuranceWithRules(insuranceBasis, rules)
  const insuranceTotal = store.hasEmployees
    ? Math.max(0, store.insurancePremiums)
    : store.insurancePremiums > 0
      ? store.insurancePremiums
      : autoInsurance.total
  const insurance: InsuranceBreakdown = store.hasEmployees
    ? { fixed: insuranceTotal, additional: 0, total: insuranceTotal, additionalBase: 0 }
    : { ...autoInsurance, total: insuranceTotal }

  let taxBase = revenue
  let taxGross = 0
  let deduction = 0
  let taxDue = 0
  let minTax: number | undefined
  let vat = 0
  let vatRate: number | undefined
  let vatMode: VatMode | undefined

  switch (store.regime) {
    case 'usn6': {
      const rate = (store.usnIncomeRate ?? rules.usnDefaultIncomeRate * 100) / 100
      taxGross = revenue * rate
      const limit = store.hasEmployees ? 0.5 : 1
      deduction = Math.min(insurance.total, taxGross * limit)
      taxDue = Math.max(0, taxGross - deduction)
      const vatCalc = calcUsnVat(store, revenue, year)
      vat = vatCalc.vat
      vatRate = vatCalc.rate
      vatMode = vatCalc.mode
      notes.push(`УСН «Доходы»: ${store.usnIncomeRate ?? 6}%`)
      notes.push(
        store.hasEmployees
          ? 'При наличии работников налог можно уменьшить страховыми взносами максимум на 50%.'
          : 'ИП без работников может уменьшить налог на 100% страховых взносов за себя.',
      )
      break
    }
    case 'usn15': {
      const rate = (store.usnProfitRate ?? rules.usnDefaultProfitRate * 100) / 100
      // Взносы ИП, подлежащие уплате за налоговый период, могут включаться
      // в расходы по УСН 15%; здесь это отражается отдельно, чтобы не
      // смешивать их с комиссиями и логистикой маркетплейса.
      taxBase = Math.max(
        0,
        revenue - marketplaceExpenses - (store.hasEmployees ? 0 : insurance.total),
      )
      taxGross = taxBase * rate
      minTax = revenue * rules.usnMinimumTaxRate
      taxDue = Math.max(taxGross, revenue > 0 ? minTax : 0)
      const vatCalc = calcUsnVat(store, revenue, year)
      vat = vatCalc.vat
      vatRate = vatCalc.rate
      vatMode = vatCalc.mode
      if (taxDue === minTax && minTax > taxGross)
        notes.push('Применён минимальный налог 1% от доходов.')
      notes.push(`УСН «Доходы − расходы»: ${store.usnProfitRate ?? 15}%`)
      break
    }
    case 'npd': {
      const rate = (store.npdRate ?? 6) / 100
      taxGross = revenue * rate
      taxDue = taxGross
      notes.push(`Ставка НПД ${store.npdRate ?? 6}%.`)
      notes.push('Страховые взносы ИП не уменьшают НПД; действует отдельный налоговый вычет НПД.')
      break
    }
    case 'psn': {
      const patent = Math.max(0, store.patentCost ?? 0)
      taxGross = patent
      const limit = store.hasEmployees ? 0.5 : 1
      deduction = Math.min(insurance.total, patent * limit)
      taxDue = Math.max(0, patent - deduction)
      taxBase = Math.max(0, store.patentPotentialIncome ?? revenue)
      notes.push(
        'ПСН: стоимость патента можно уменьшить на страховые взносы; при наличии работников действует ограничение 50%.',
      )
      if (!store.patentPotentialIncome)
        notes.push('Для точного расчёта 1% по ПСН нужен потенциально возможный доход из патента.')
      break
    }
    case 'osno': {
      taxBase = Math.max(
        0,
        revenue -
          marketplaceExpenses -
          (store.legalForm === 'ip' || !store.legalForm ? insurance.total : 0),
      )
      if (store.legalForm === 'ooo') {
        taxDue = taxBase * 0.25
        taxGross = taxDue
        notes.push(`ОСНО для ООО: налог на прибыль 25% в ${year} году.`)
      } else {
        const ndfl = calcIpNdflForYear(taxBase, year)
        taxDue = ndfl.amount
        taxGross = taxDue
        notes.push(
          `ОСНО для ИП: НДФЛ с предпринимательского дохода по прогрессивной шкале 13–22% в ${ndfl.appliedYear} году.`,
        )
        if (ndfl.isFallback) {
          notes.push(
            `Прогрессивная шкала НДФЛ на ${year} год ещё не добавлена — применена шкала ${ndfl.appliedYear} года.`,
          )
        }
      }
      vat = (revenue * 0.22) / 1.22
      vatRate = 0.22
      notes.push('НДС 22%; входной НДС пока не моделируется.')
      break
    }
  }

  if (
    (store.regime === 'usn6' || store.regime === 'usn15') &&
    revenue > rules.usnVatExemptionThreshold
  ) {
    if (vatRate === 0.05) notes.push('НДС 5%: специальная ставка без вычета входного НДС.')
    if (vatRate === 0.07) notes.push('НДС 7%: специальная ставка без вычета входного НДС.')
    if (vatRate === 0.22)
      notes.push(
        'НДС 22%: при выборе общей ставки возможны вычеты входного НДС при соблюдении условий НК РФ.',
      )
  } else if (store.regime === 'usn6' || store.regime === 'usn15') {
    notes.push(`При доходе до 20 млн ₽ в ${year} году действует освобождение от НДС по УСН.`)
  }

  if (store.regime === 'psn' && store.patentPotentialIncome == null) {
    notes.push(
      'Патентные параметры ещё не заполнены: стоимость патента и потенциальный доход нужно взять из выданного патента.',
    )
  }

  const totalTaxDue = taxDue + vat
  return {
    storeId: store.id,
    storeName: store.name,
    regime: store.regime,
    regimeLabel: REGIME_LABELS[store.regime],
    revenue,
    expenses: marketplaceExpenses,
    commission: s.commission,
    logistics: s.logistics,
    ads: s.ads,
    otherExpenses: s.otherExpenses,
    taxBase,
    taxGross,
    deduction,
    taxDue,
    totalTaxDue,
    minTax,
    effectiveRate: revenue > 0 ? (totalTaxDue / revenue) * 100 : 0,
    insurance,
    vat,
    vatRate,
    vatMode,
    notes,
  }
}

export function quarterlyAdvances(store: Store, ops: Operation[], year: number) {
  const quarters = [
    { label: '1 квартал', from: `${year}-01-01`, to: `${year}-03-31`, payBy: `28.04.${year}` },
    { label: 'Полугодие', from: `${year}-01-01`, to: `${year}-06-30`, payBy: `28.07.${year}` },
    { label: '9 месяцев', from: `${year}-01-01`, to: `${year}-09-30`, payBy: `28.10.${year}` },
    { label: 'Год', from: `${year}-01-01`, to: `${year}-12-31`, payBy: `28.04.${year + 1}` },
  ]
  let paid = 0
  return quarters.map((q) => {
    // Авансы по УСН — кассовый метод: отбираем по дате признания дохода.
    const periodOps = filterPeriod(ops, q, 'cash')
    const calc = calcTax(store, periodOps, year)
    const advance = Math.max(0, calc.taxDue - paid)
    paid += advance
    return { ...q, calc, advance }
  })
}

export const fmtMoney = (n: number) =>
  new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.round(n)) + ' ₽'
export const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split('-')
  return `${d}.${m}.${y}`
}
