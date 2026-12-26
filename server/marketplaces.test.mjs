import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SYNCERS,
  ozonAccrualDayTotals,
  ozonAccrualList,
  ozonAccrualTypeMap,
} from './marketplaces.mjs'

/*
 * Эти тесты страхуют от одной конкретной беды: Ozon меняет формат ответа, а
 * коннектор молча возвращает ноль, и владелец видит «продаж не было». Поэтому
 * почти каждый тест ниже проверяет не разбор, а падение с перечислением
 * фактических полей ответа.
 *
 * Имена полей в фикстурах не выдуманы: они взяты из двух независимых
 * работающих реализаций (см. комментарий в начале блока OZON). Единственное
 * поле, которого в них нет, — цена покупателя; в тестах она подставляется через
 * revenuePath, чтобы было видно, что механика работает, как только путь станет
 * известен.
 */

const money = (amount) => ({ amount: String(amount), currency: 'RUB' })

const itemAccrual = (overrides = {}) => ({
  accrued_category: 'ITEM',
  total_amount: money('-21.75'),
  posting: {
    products: [
      {
        buyer_price: money('1290.00'),
        delivery: { services: [{ type_id: 32, accrued: money('-55.50') }] },
      },
    ],
  },
  item_fees: {
    fees: [{ fees: [{ type_id: 1, accrued: money('-621.60') }] }],
  },
  ...overrides,
})

const typeNames = new Map([
  ['1', 'Комиссия за эквайринг'],
  ['32', 'Обратная логистика'],
  ['77', 'Продвижение в поиске'],
  ['88', 'Баллы за скидки'],
])

describe('ozonAccrualTypeMap', () => {
  it('читает справочник типов и берёт описание как название', () => {
    const names = ozonAccrualTypeMap({
      accrual_types: [
        { id: 1, description: 'Комиссия за эквайринг', name: 'acquiring' },
        { id: 32, name: 'Обратная логистика' },
      ],
    })
    expect(names.get('1')).toBe('Комиссия за эквайринг')
    expect(names.get('32')).toBe('Обратная логистика')
  })

  it('понимает ответ, завёрнутый в result', () => {
    const names = ozonAccrualTypeMap({ result: { accrual_types: [{ id: 5, name: 'Хранение' }] } })
    expect(names.get('5')).toBe('Хранение')
  })

  it('падает с перечислением фактических ключей, если массива нет', () => {
    expect(() => ozonAccrualTypeMap({ items: [], cursor: 'x' })).toThrow(/items, cursor/)
  })
})

describe('ozonAccrualList', () => {
  it('пустой список начислений — законный ответ, это не ошибка', () => {
    expect(ozonAccrualList({ accruals: [], last_id: '' }, '2026-03-01')).toEqual([])
  })

  it('понимает ответ, завёрнутый в result', () => {
    expect(ozonAccrualList({ result: { accruals: [{ a: 1 }] } }, '2026-03-01')).toHaveLength(1)
  })

  it('падает, а не возвращает пусто, если ключа accruals нет', () => {
    expect(() => ozonAccrualList({ operations: [], page_count: 1 }, '2026-03-01')).toThrow(
      /operations, page_count/,
    )
  })

  it('падает на ответе, который вообще не разобрался', () => {
    expect(() => ozonAccrualList(null, '2026-03-01')).toThrow(/ответ пуст/)
  })
})

describe('ozonAccrualDayTotals', () => {
  it('без известного поля выручки падает и показывает фактические поля начисления', () => {
    expect(() => ozonAccrualDayTotals([itemAccrual()], { typeNames, revenuePath: '' })).toThrow(
      /posting\.products\[\]\.buyer_price\.amount/,
    )
  })

  it('и объясняет, почему не подставляет сумму к перечислению', () => {
    expect(() => ozonAccrualDayTotals([itemAccrual()], { typeNames, revenuePath: '' })).toThrow(
      /комиссия маркетплейса налог не уменьшает/,
    )
  })

  it('берёт выручку по заданному пути и суммирует по товарам отправления', () => {
    const accrual = itemAccrual({
      posting: {
        products: [{ buyer_price: money('1000') }, { buyer_price: money('290.50') }],
      },
    })
    const { totals } = ozonAccrualDayTotals([accrual], {
      typeNames,
      revenuePath: 'posting.products[].buyer_price',
    })
    expect(totals.revenue).toBeCloseTo(1290.5, 2)
  })

  it('выручка — цена покупателя, а не нетто из total_amount', () => {
    const { totals } = ozonAccrualDayTotals([itemAccrual()], {
      typeNames,
      revenuePath: 'posting.products[].buyer_price',
    })
    expect(totals.revenue).toBeCloseTo(1290, 2)
    expect(totals.revenue).not.toBeCloseTo(21.75, 2)
  })

  it('разносит удержания по колонкам, опираясь на названия из справочника', () => {
    const { totals, unknownTypeIds } = ozonAccrualDayTotals([itemAccrual()], {
      typeNames,
      revenuePath: 'posting.products[].buyer_price',
    })
    expect(totals.commission).toBeCloseTo(-621.6, 2)
    expect(totals.logistics).toBeCloseTo(-55.5, 2)
    expect(unknownTypeIds.size).toBe(0)
  })

  it('рекламу узнаёт по названию типа', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      total_amount: money('-300'),
      item_fees: { fees: [{ fees: [{ type_id: 77, accrued: money('-300') }] }] },
    }
    const { totals } = ozonAccrualDayTotals([accrual], { typeNames, revenuePath: 'x' })
    expect(totals.ads).toBeCloseTo(-300, 2)
    expect(totals.otherExpenses).toBe(0)
  })

  it('баллы идут в отдельное поле и ни в выручку, ни в расходы', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      total_amount: money('-140'),
      item_fees: { fees: [{ fees: [{ type_id: 88, accrued: money('-140') }] }] },
    }
    const { totals } = ozonAccrualDayTotals([accrual], { typeNames, revenuePath: 'x' })
    expect(totals.points).toBeCloseTo(-140, 2)
    expect(totals.revenue).toBe(0)
    expect(totals.commission).toBe(0)
    expect(totals.logistics).toBe(0)
    expect(totals.ads).toBe(0)
    expect(totals.otherExpenses).toBe(0)
  })

  it('неопознанный тип удержания уходит в прочие расходы и называется в отчёте', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      total_amount: money('-10'),
      item_fees: { fees: [{ fees: [{ type_id: 999, accrued: money('-10') }] }] },
    }
    const { totals, unknownTypeIds } = ozonAccrualDayTotals([accrual], {
      typeNames,
      revenuePath: 'x',
    })
    expect(totals.otherExpenses).toBeCloseTo(-10, 2)
    expect([...unknownTypeIds]).toEqual(['999'])
  })

  it('услуга без детализации берётся по total_amount и считается отдельно', () => {
    const accrual = { accrued_category: 'NON_ITEM', total_amount: money('-500') }
    const { totals, accrualsWithoutFees } = ozonAccrualDayTotals([accrual], {
      typeNames,
      revenuePath: 'x',
    })
    expect(totals.otherExpenses).toBeCloseTo(-500, 2)
    expect(accrualsWithoutFees).toBe(1)
  })

  it('нетто продажи в расходы не попадает', () => {
    const accrual = {
      accrued_category: 'ITEM',
      total_amount: money('-21.75'),
      posting: { products: [{ buyer_price: money('1290') }] },
    }
    const { totals, accrualsWithoutFees } = ozonAccrualDayTotals([accrual], {
      typeNames,
      revenuePath: 'posting.products[].buyer_price',
    })
    expect(totals.otherExpenses).toBe(0)
    expect(accrualsWithoutFees).toBe(0)
  })

  it('разворачивает числа, обёрнутые в protobuf-строку', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      item_fees: { fees: [{ fees: [{ type_id: 1, accrued: 'value:"-12.34"' }] }] },
    }
    const { totals } = ozonAccrualDayTotals([accrual], { typeNames, revenuePath: 'x' })
    expect(totals.commission).toBeCloseTo(-12.34, 2)
  })

  it('падает, если нет accrued_category — по нему отличают продажу от услуги', () => {
    expect(() =>
      ozonAccrualDayTotals([{ total_amount: money('-1'), sku: 123 }], {
        typeNames,
        revenuePath: 'x',
      }),
    ).toThrow(/total_amount\.amount/)
  })

  it('падает, если у удержания нет суммы', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      item_fees: { fees: [{ fees: [{ type_id: 1, value: money('-5') }] }] },
    }
    expect(() => ozonAccrualDayTotals([accrual], { typeNames, revenuePath: 'x' })).toThrow(
      /type_id, value\.amount, value\.currency/,
    )
  })

  it('падает, если путь до выручки задан, но в ответе его нет', () => {
    expect(() =>
      ozonAccrualDayTotals([itemAccrual()], { typeNames, revenuePath: 'posting.products[].price' }),
    ).toThrow(/не нашлась выручка по пути/)
  })

  it('падает понятно, если вложенное поле пришло не массивом', () => {
    const accrual = {
      accrued_category: 'NON_ITEM',
      item_fees: { fees: { type_id: 1, accrued: money('-5') } },
    }
    expect(() => ozonAccrualDayTotals([accrual], { typeNames, revenuePath: 'x' })).toThrow(
      /item_fees\.fees пришло не массивом/,
    )
  })

  it('на пустом дне возвращает нули, не падая', () => {
    const { totals } = ozonAccrualDayTotals([], { typeNames, revenuePath: 'x' })
    expect(totals).toEqual({
      revenue: 0,
      commission: 0,
      logistics: 0,
      ads: 0,
      otherExpenses: 0,
      points: 0,
    })
  })
})

/* ------------------------ ozonSync целиком ------------------------- */

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ozonSync', () => {
  it('отдаёт фронтенду тот же контракт по дням и выносит баллы отдельным полем', async () => {
    vi.stubGlobal('fetch', async (url, init) => {
      if (String(url).endsWith('/v1/finance/accrual/types')) {
        return jsonResponse({
          accrual_types: [
            { id: 1, description: 'Комиссия за эквайринг' },
            { id: 32, description: 'Обратная логистика' },
            { id: 88, description: 'Баллы за скидки' },
          ],
        })
      }
      const body = JSON.parse(init.body)
      if (body.date === '2026-11-20') {
        return jsonResponse({
          accruals: [
            itemAccrual(),
            {
              accrued_category: 'NON_ITEM',
              total_amount: money('-140'),
              item_fees: { fees: [{ fees: [{ type_id: 88, accrued: money('-140') }] }] },
            },
          ],
          last_id: '',
        })
      }
      return jsonResponse({ accruals: [], last_id: '' })
    })

    const operations = await SYNCERS.ozon({
      clientId: '1',
      apiKey: 'k',
      dateFrom: '2026-11-20',
      dateTo: '2026-11-21',
      revenuePath: 'posting.products[].buyer_price',
    })

    expect(operations).toHaveLength(1)
    const [day] = operations
    expect(day.date).toBe('2026-11-20')
    expect(day.revenue).toBeCloseTo(1290, 2)
    expect(day.commission).toBeCloseTo(621.6, 2)
    expect(day.logistics).toBeCloseTo(55.5, 2)
    expect(day.ads).toBe(0)
    expect(day.otherExpenses).toBe(0)
    expect(day.pointsForDiscounts).toBeCloseTo(-140, 2)
    expect(day.note).toMatch(/^API: ozon/)
    expect(day.note).toMatch(/решение за бухгалтером/)
  })

  it('на ответе неожиданного формата падает, а не возвращает пустой список', async () => {
    vi.stubGlobal('fetch', async (url) => {
      if (String(url).endsWith('/v1/finance/accrual/types')) {
        return jsonResponse({ accrual_types: [] })
      }
      // Так выглядел бы ответ старого метода: ключи другие, список пустой.
      return jsonResponse({ result: { operations: [], page_count: 1 } })
    })

    await expect(
      SYNCERS.ozon({
        clientId: '1',
        apiKey: 'k',
        dateFrom: '2026-11-20',
        dateTo: '2026-11-20',
        revenuePath: 'posting.products[].buyer_price',
      }),
    ).rejects.toThrow(/без массива accruals/)
  })

  it('на 404 говорит, что метода нет, а не что ключ плохой', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ message: '404 page not found' }, 404))
    await expect(
      SYNCERS.ozon({
        clientId: '1',
        apiKey: 'k',
        dateFrom: '2026-11-20',
        dateTo: '2026-11-20',
        revenuePath: 'x',
      }),
    ).rejects.toThrow(/отключённый\s+метод/)
  })

  it('день без начислений не заводит нулевую строку', async () => {
    vi.stubGlobal('fetch', async (url) => {
      if (String(url).endsWith('/v1/finance/accrual/types')) {
        return jsonResponse({ accrual_types: [] })
      }
      return jsonResponse({ accruals: [], last_id: '' })
    })

    const operations = await SYNCERS.ozon({
      clientId: '1',
      apiKey: 'k',
      dateFrom: '2026-11-20',
      dateTo: '2026-11-22',
      revenuePath: 'posting.products[].buyer_price',
    })
    // Пустой период — законный ответ: продаж действительно не было. Нулевые
    // строки за каждый день приложение приняло бы за данные.
    expect(operations).toEqual([])
  })

  it('не берётся за период, который превратился бы в сотни запросов', async () => {
    await expect(
      SYNCERS.ozon({ clientId: '1', apiKey: 'k', dateFrom: '2024-01-01', dateTo: '2026-01-01' }),
    ).rejects.toThrow(/один день за запрос/)
  })
})
