import { describe, expect, it } from 'vitest'
import { classifyFlow, parseBankStatement, statementToOperations } from '@/lib/bankStatement'

const OUR_ACCOUNT = '40802810500000000001'

const doc = (fields: Record<string, string>) =>
  [
    'СекцияДокумент=Платежное поручение',
    ...Object.entries(fields).map(([k, v]) => `${k}=${v}`),
    'КонецДокумента',
  ].join('\r\n')

const statement = (docs: string[], head: Record<string, string> = {}) =>
  [
    '1CClientBankExchange',
    'ВерсияФормата=1.03',
    'Кодировка=Windows',
    'Отправитель=Точка Банк',
    'ДатаНачала=01.01.2026',
    'ДатаКонца=31.03.2026',
    `РасчСчет=${OUR_ACCOUNT}`,
    ...Object.entries(head).map(([k, v]) => `${k}=${v}`),
    'СекцияРасчСчет',
    `РасчСчет=${OUR_ACCOUNT}`,
    'НачальныйОстаток=15000.00',
    'КонечныйОстаток=120000.00',
    'КонецРасчСчет',
    ...docs,
    'КонецФайла',
    '',
  ].join('\r\n')

describe('разбор файла выписки', () => {
  it('читает шапку, остатки и период', () => {
    const parsed = parseBankStatement(statement([]))
    expect(parsed.account).toBe(OUR_ACCOUNT)
    expect(parsed.bankHint).toBe('Точка Банк')
    expect(parsed.dateFrom).toBe('2026-01-01')
    expect(parsed.dateTo).toBe('2026-03-31')
    expect(parsed.openingBalance).toBe(15000)
    expect(parsed.closingBalance).toBe(120000)
  })

  it('отказывается от файла не того формата', () => {
    expect(() => parseBankStatement('Дата;Сумма\n01.01.2026;100')).toThrow(/1CClientBankExchange/)
  })

  it('определяет направление по нашему счёту', () => {
    const parsed = parseBankStatement(
      statement([
        doc({
          Номер: '1',
          Дата: '15.01.2026',
          Сумма: '50000.00',
          ПлательщикСчет: '40702810900000000777',
          Плательщик: 'ООО "РОМАШКА"',
          ПлательщикИНН: '7701234567',
          ПолучательСчет: OUR_ACCOUNT,
          Получатель: 'ИП Леонтьев',
          НазначениеПлатежа: 'Оплата по счёту 12 за товар',
        }),
        doc({
          Номер: '2',
          Дата: '16.01.2026',
          Сумма: '8000.00',
          ПлательщикСчет: OUR_ACCOUNT,
          Плательщик: 'ИП Леонтьев',
          ПолучательСчет: '40702810900000000888',
          Получатель: 'ООО "АРЕНДА"',
          НазначениеПлатежа: 'Аренда помещения',
        }),
      ]),
    )
    expect(parsed.documents.map((d) => d.direction)).toEqual(['in', 'out'])
    expect(parsed.documents[0].counterparty).toBe('ООО "РОМАШКА"')
    expect(parsed.documents[1].counterparty).toBe('ООО "АРЕНДА"')
  })

  it('пропускает документы без даты или суммы и сообщает о них', () => {
    const parsed = parseBankStatement(
      statement([doc({ Номер: '7', Сумма: '0.00', ПолучательСчет: OUR_ACCOUNT })]),
    )
    expect(parsed.documents).toHaveLength(0)
    expect(parsed.problems[0]).toContain('7')
  })
})

describe('классификация поступлений', () => {
  const income = (counterparty: string, purpose = '', counterpartyInn = '') =>
    classifyFlow({
      direction: 'in',
      counterparty,
      counterpartyInn,
      purpose,
      payerInn: counterpartyInn,
      payeeInn: '',
    })

  it('узнаёт выплату Ozon', () => {
    expect(income('ООО "ИНТЕРНЕТ РЕШЕНИЯ"', 'Перечисление по договору оферты').flow).toBe(
      'marketplace_payout',
    )
  })

  it('узнаёт выплату Wildberries', () => {
    expect(income('ООО "ВАЙЛДБЕРРИЗ"', 'Оплата за товар').flow).toBe('marketplace_payout')
  })

  it('узнаёт выплату Яндекс Маркета', () => {
    expect(income('ООО "ЯНДЕКС.МАРКЕТ"', '').flow).toBe('marketplace_payout')
  })

  it('не путает Озон Банк с маркетплейсом Ozon', () => {
    expect(income('ООО "ОЗОН БАНК"', 'Зачисление по эквайрингу').flow).not.toBe(
      'marketplace_payout',
    )
  })

  it('считает выручкой обычную оплату от покупателя', () => {
    expect(income('ООО "РОМАШКА"', 'Оплата по счёту 12 за товар').flow).toBe('revenue')
  })

  it('не считает выручкой перевод между своими счетами по ИНН', () => {
    expect(
      classifyFlow(
        {
          direction: 'in',
          counterparty: 'ИП Леонтьев М.А.',
          counterpartyInn: '660000000000',
          purpose: 'Пополнение',
          payerInn: '660000000000',
          payeeInn: '660000000000',
        },
        { ownInn: '660000000000' },
      ).flow,
    ).toBe('transfer')
  })

  it('не считает выручкой перевод собственных средств по назначению платежа', () => {
    expect(income('ИП Леонтьев', 'Перевод собственных средств').flow).toBe('transfer')
  })

  it('не считает выручкой возврат налога и займы', () => {
    expect(income('УФК по Свердловской области', 'Возврат излишне уплаченного налога').flow).toBe(
      'other',
    )
    expect(income('ООО "ПАРТНЁР"', 'Выдача кредита по договору').flow).toBe('other')
  })

  it('любое списание — расход', () => {
    expect(
      classifyFlow({
        direction: 'out',
        counterparty: 'ООО "АРЕНДА"',
        counterpartyInn: '',
        purpose: 'Аренда',
        payerInn: '',
        payeeInn: '',
      }).flow,
    ).toBe('expense')
  })
})

describe('превращение выписки в операции', () => {
  const parsed = () =>
    parseBankStatement(
      statement([
        doc({
          Номер: '1',
          Дата: '15.01.2026',
          Сумма: '50000.00',
          ПлательщикСчет: '40702810900000000777',
          Плательщик: 'ООО "РОМАШКА"',
          ПолучательСчет: OUR_ACCOUNT,
          НазначениеПлатежа: 'Оплата по счёту 12',
        }),
        doc({
          Номер: '2',
          Дата: '15.01.2026',
          Сумма: '25000.00',
          ПлательщикСчет: '40702810900000000999',
          Плательщик: 'ООО "СИРЕНЬ"',
          ПолучательСчет: OUR_ACCOUNT,
          НазначениеПлатежа: 'Оплата по счёту 13',
        }),
        doc({
          Номер: '3',
          Дата: '20.01.2026',
          Сумма: '300000.00',
          ПлательщикСчет: '40702810900000000111',
          Плательщик: 'ООО "ИНТЕРНЕТ РЕШЕНИЯ"',
          ПолучательСчет: OUR_ACCOUNT,
          НазначениеПлатежа: 'Перечисление по договору',
        }),
        doc({
          Номер: '4',
          Дата: '21.01.2026',
          Сумма: '8000.00',
          ПлательщикСчет: OUR_ACCOUNT,
          ПолучательСчет: '40702810900000000888',
          Получатель: 'ООО "АРЕНДА"',
          НазначениеПлатежа: 'Аренда',
        }),
      ]),
    )

  it('сворачивает поступления по дню и виду движения, расходы отбрасывает', () => {
    const ops = statementToOperations(parsed(), { storeId: 'store-1', bank: 'tochka' })
    expect(ops).toHaveLength(2)
    const [first, second] = ops
    expect(first).toMatchObject({
      date: '2026-01-15',
      revenue: 75000,
      flow: 'revenue',
      source: 'tochka',
      sourceType: 'bank_statement',
    })
    expect(first.counterparty).toContain('РОМАШКА')
    expect(first.counterparty).toContain('СИРЕНЬ')
    expect(second).toMatchObject({
      date: '2026-01-20',
      revenue: 300000,
      flow: 'marketplace_payout',
    })
  })

  it('дата зачисления и есть дата признания дохода: обе даты совпадают, базис payout', () => {
    const ops = statementToOperations(parsed(), { storeId: 'store-1', bank: 'tochka' })
    expect(ops.every((o) => o.cashDate === o.date)).toBe(true)
    expect(ops.every((o) => o.cashDateBasis === 'payout')).toBe(true)
  })

  it('операции выписки не имеют маркетплейса — только источник', () => {
    const ops = statementToOperations(parsed(), { storeId: 'store-1', bank: 'alfa' })
    expect(ops.every((o) => o.marketplace === undefined)).toBe(true)
    expect(ops.every((o) => o.source === 'alfa')).toBe(true)
  })
})

describe('операции из API банка', () => {
  it('классифицирует проводки API теми же правилами, что и файл', async () => {
    const { apiRowsToOperations } = await import('@/lib/bankStatement')
    const ops = apiRowsToOperations(
      [
        {
          date: '2026-04-01',
          amount: 120000,
          direction: 'in',
          counterparty: 'ООО "ИНТЕРНЕТ РЕШЕНИЯ"',
          counterpartyInn: '7704217370',
          purpose: 'Перечисление по договору',
        },
        {
          date: '2026-04-02',
          amount: 45000,
          direction: 'in',
          counterparty: 'ООО "РОМАШКА"',
          counterpartyInn: '7701234567',
          purpose: 'Оплата по счёту 9',
        },
        {
          date: '2026-04-03',
          amount: 9000,
          direction: 'out',
          counterparty: 'ООО "АРЕНДА"',
          counterpartyInn: '',
          purpose: 'Аренда',
        },
      ],
      { storeId: 'store-1', bank: 'tochka' },
    )
    expect(ops).toHaveLength(2)
    expect(ops[0]).toMatchObject({ flow: 'marketplace_payout', revenue: 120000 })
    expect(ops[1]).toMatchObject({ flow: 'revenue', revenue: 45000, source: 'tochka' })
  })
})
