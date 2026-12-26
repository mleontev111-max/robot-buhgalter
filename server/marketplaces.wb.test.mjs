import { afterEach, describe, expect, it, vi } from 'vitest'

import { SYNCERS, TESTERS, wbReportRowsToEntries } from './marketplaces.mjs'

/**
 * Отчёт WB о реализации: разбор ответа и поведение при неожиданном формате.
 *
 * Главное, что здесь проверяется, — приложение НИКОГДА не возвращает тихий
 * ноль. Для налогового контура заниженная выручка хуже падения.
 */

/** Строка нового (camelCase) формата: деньги приходят строками. */
const saleRow = (overrides = {}) => ({
  rrdId: 1,
  rrDate: '2026-11-03',
  sellerOperName: 'Продажа',
  retailPrice: '1500',
  retailAmount: '1249.50',
  forPay: '980.10',
  ppvzSalesCommission: '210.40',
  deliveryService: '55',
  rebillLogisticCost: '0',
  paidStorage: '0',
  penalty: '0',
  deduction: '0',
  paidAcceptance: '0',
  ...overrides,
})

const okResponse = (payload) => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  text: async () => JSON.stringify(payload),
})

const errorResponse = (status, payload) => ({
  ok: false,
  status,
  headers: new Headers(),
  text: async () => JSON.stringify(payload),
})

const WB_404 = {
  detail: 'Please consult the https://dev.wildberries.ru/openapi/api-information',
  origin: 'ag-statistics',
  status: 404,
  statusText: 'Not Found',
  title: 'path not found',
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('wbReportRowsToEntries: разбор ответа', () => {
  it('берёт выручку из retailAmount, а не из forPay', () => {
    const [entry] = wbReportRowsToEntries([saleRow()])
    expect(entry.date).toBe('2026-11-03')
    // 1249.50 — то, что заплатил покупатель. 980.10 (forPay) занизило бы базу УСН.
    expect(entry.revenue).toBe(1249.5)
    expect(entry.commission).toBe(210.4)
    expect(entry.logistics).toBe(55)
    expect(entry.otherExpenses).toBe(0)
  })

  it('разбирает дату в формате даты со временем', () => {
    const [entry] = wbReportRowsToEntries([saleRow({ rrDate: '2026-11-03T00:00:00Z' })])
    expect(entry.date).toBe('2026-11-03')
  })

  it('возврат уменьшает выручку', () => {
    const [entry] = wbReportRowsToEntries([
      saleRow({ sellerOperName: 'Возврат', retailAmount: '400' }),
    ])
    expect(entry.revenue).toBe(-400)
  })

  it('служебные строки не дают выручки, но дают расходы', () => {
    const [entry] = wbReportRowsToEntries([
      saleRow({
        sellerOperName: 'Логистика',
        retailAmount: '0',
        ppvzSalesCommission: '0',
        deliveryService: '120.25',
        rebillLogisticCost: '10',
        paidStorage: '30',
        penalty: '15',
        deduction: '5',
        paidAcceptance: '2.5',
      }),
    ])
    expect(entry.revenue).toBe(0)
    expect(entry.logistics).toBe(130.25)
    expect(entry.otherExpenses).toBe(52.5)
  })

  it('понимает и старый snake_case, и числа вместо строк', () => {
    const [entry] = wbReportRowsToEntries([
      {
        rrd_id: 7,
        rr_dt: '2026-11-04',
        supplier_oper_name: 'Продажа',
        retail_amount: 1000,
        ppvz_sales_commission: 180,
        delivery_rub: 40,
        storage_fee: 3,
        acceptance: 1,
      },
    ])
    expect(entry.revenue).toBe(1000)
    expect(entry.commission).toBe(180)
    expect(entry.logistics).toBe(40)
    expect(entry.otherExpenses).toBe(4)
  })

  it('период без продаж, но со знакомыми услугами — это не ошибка', () => {
    const entries = wbReportRowsToEntries([
      saleRow({ sellerOperName: 'Хранение', retailAmount: '0', paidStorage: '12' }),
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0].revenue).toBe(0)
  })
})

describe('wbReportRowsToEntries: неожиданный формат — падаем, а не возвращаем ноль', () => {
  it('ответ не списком', () => {
    expect(() => wbReportRowsToEntries({ detail: 'path not found' })).toThrow(
      /не список строк отчёта/,
    )
    expect(() => wbReportRowsToEntries(null)).toThrow(/не список строк отчёта/)
  })

  it('у продажи нет retailAmount — перечисляет реальные ключи и запрещает подмену forPay', () => {
    const row = { rrdId: 1, rrDate: '2026-11-03', sellerOperName: 'Продажа', forPay: '980.10' }
    let thrown
    try {
      wbReportRowsToEntries([row])
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown.message).toContain('retailAmount')
    expect(thrown.message).toContain('forPay')
    // В сообщении перечислены ровно те ключи, которые пришли.
    expect(thrown.message).toContain('rrdId, rrDate, sellerOperName, forPay')
  })

  it('нет даты операции', () => {
    expect(() => wbReportRowsToEntries([saleRow({ rrDate: undefined })])).toThrow(/rrDate/)
  })

  it('нет обоснования для оплаты', () => {
    expect(() => wbReportRowsToEntries([saleRow({ sellerOperName: undefined })])).toThrow(
      /sellerOperName/,
    )
  })

  it('деньги пришли не числом', () => {
    expect(() => wbReportRowsToEntries([saleRow({ retailAmount: 'нет данных' })])).toThrow(
      /retailAmount/,
    )
    expect(() => wbReportRowsToEntries([saleRow({ paidStorage: 'ошибка' })])).toThrow(/paidStorage/)
  })

  it('WB переименовал «Продажу»: ни одной продажи при незнакомых операциях — ошибка', () => {
    let thrown
    try {
      wbReportRowsToEntries([
        saleRow({ sellerOperName: 'Реализация товара', retailAmount: '1000' }),
        saleRow({ rrdId: 2, sellerOperName: 'Реализация товара', retailAmount: '2000' }),
      ])
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown.message).toContain('Реализация товара')
    expect(thrown.message).toMatch(/нулевую выручку/)
  })

  it('строка не объект', () => {
    expect(() => wbReportRowsToEntries(['строка'])).toThrow(/не является объектом/)
  })
})

describe('wbTest дёргает тот же метод, что и синхронизация', () => {
  it('ходит POST-ом в finance-api, а не в /ping', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse([]))
    await expect(TESTERS.wb({ apiKey: 'token' })).resolves.toBe(true)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed')
    expect(init.method).toBe('POST')
    expect(url).not.toContain('/ping')
    expect(JSON.parse(init.body)).toMatchObject({ rrdId: 0, limit: 1 })
  })

  it('404 от WB — красный коннектор с объяснением, а не «Подключено»', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(errorResponse(404, WB_404))
    await expect(TESTERS.wb({ apiKey: 'token' })).rejects.toThrow(/путь не найден/)
  })

  it('токен без категории «Финансы» — понятная инструкция', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      errorResponse(401, { message: 'token is not valid for this category' }),
    )
    await expect(TESTERS.wb({ apiKey: 'token' })).rejects.toThrow(/категори[июя] «Финансы»/)
  })

  it('исчерпан лимит частоты — честно говорит повторить через минуту', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(errorResponse(429, { message: 'too many' }))
    await expect(TESTERS.wb({ apiKey: 'token' })).rejects.toThrow(/через минуту/)
  })
})

describe('wbSync', () => {
  it('складывает строки отчёта в операции по дням', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okResponse([
        saleRow(),
        saleRow({ rrdId: 2, retailAmount: '250.50', ppvzSalesCommission: '40' }),
        saleRow({ rrdId: 3, rrDate: '2026-11-04', sellerOperName: 'Возврат', retailAmount: '100' }),
      ]),
    )
    const operations = await SYNCERS.wb({
      apiKey: 'token',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    })
    expect(operations).toEqual([
      {
        date: '2026-11-03',
        revenue: 1500,
        commission: 250.4,
        logistics: 110,
        ads: 0,
        otherExpenses: 0,
        note: 'API: wb',
      },
      {
        date: '2026-11-04',
        revenue: -100,
        commission: 210.4,
        logistics: 55,
        ads: 0,
        otherExpenses: 0,
        note: 'API: wb',
      },
    ])
  })

  it('не подменяет основной отчёт приближённым резервом молча', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(errorResponse(404, WB_404))
    await expect(
      SYNCERS.wb({ apiKey: 'token', dateFrom: '2026-11-01', dateTo: '2026-11-30' }),
    ).rejects.toThrow(/путь не найден/)
    // Один запрос: к /supplier/sales за спиной владельца никто не ходил.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).not.toContain('supplier/sales')
  })

  it('резерв включается только явно и помечает каждую операцию', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('sales-reports/detailed')) return errorResponse(404, WB_404)
      return okResponse([
        { date: '2026-11-03', saleID: 'S1', finishedPrice: 1000, forPay: 820 },
        { date: '2026-11-03', saleID: 'R2', finishedPrice: 200, forPay: 160 },
      ])
    })
    const operations = await SYNCERS.wb({
      apiKey: 'token',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      allowSalesFallback: true,
    })
    expect(operations).toHaveLength(1)
    expect(operations[0].revenue).toBe(800)
    expect(operations[0].commission).toBe(180)
    expect(operations[0].note).toContain('РЕЗЕРВ')
    expect(operations[0].note).toContain('приближённая')
  })

  it('резерв тоже не прячет неожиданный формат', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('sales-reports/detailed')) return errorResponse(404, WB_404)
      return okResponse([{ date: '2026-11-03', saleID: 'S1', priceWithDisc: 1000 }])
    })
    await expect(
      SYNCERS.wb({
        apiKey: 'token',
        dateFrom: '2026-11-01',
        dateTo: '2026-11-30',
        allowSalesFallback: true,
      }),
    ).rejects.toThrow(/finishedPrice/)
  })
})
