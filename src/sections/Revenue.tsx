import { useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ChevronLeft, ChevronRight, Info, Landmark, TrendingUp, Wallet } from 'lucide-react'
import type { AppState } from '@/types'
import { fmtMoney } from '@/lib/tax'
import {
  buildRevenueReport,
  monthPeriod,
  quarterPeriod,
  yearPeriod,
  type RevenuePeriod,
} from '@/lib/revenue'
import { REVENUE_SOURCES, sourceChartColor } from '@/lib/revenueSources'

type Mode = 'year' | 'quarter' | 'month'

const CHART_HEIGHT = 176

/** Фиксированный порядок сегментов в столбце — один и тот же во всех месяцах. */
const STACK_ORDER = REVENUE_SOURCES.map((source) => source.id)
const sourceLabel = (id: string) => REVENUE_SOURCES.find((source) => source.id === id)?.name ?? id

const periodFor = (mode: Mode, year: number, index: number): RevenuePeriod =>
  mode === 'year'
    ? yearPeriod(year)
    : mode === 'quarter'
      ? quarterPeriod(year, index)
      : monthPeriod(year, index)

const shortMonth = (ym: string) => {
  const names = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
  return names[Number(ym.slice(5, 7)) - 1] ?? ym
}

export default function Revenue({ state }: { state: AppState }) {
  const now = new Date()
  const [mode, setMode] = useState<Mode>('year')
  const [year, setYear] = useState(now.getFullYear())
  const [index, setIndex] = useState(
    now.getMonth() + 1, // для месяца; для квартала пересчитывается ниже
  )
  const [storeFilter, setStoreFilter] = useState('all')

  const safeIndex = mode === 'quarter' ? Math.min(4, Math.max(1, Math.ceil(index / 3))) : index
  const period = useMemo(() => periodFor(mode, year, safeIndex), [mode, year, safeIndex])
  const storeIds = useMemo(() => (storeFilter === 'all' ? undefined : [storeFilter]), [storeFilter])

  const previousPeriod = useMemo(() => {
    if (mode === 'year') return yearPeriod(year - 1)
    if (mode === 'quarter')
      return safeIndex > 1 ? quarterPeriod(year, safeIndex - 1) : quarterPeriod(year - 1, 4)
    return safeIndex > 1 ? monthPeriod(year, safeIndex - 1) : monthPeriod(year - 1, 12)
  }, [mode, year, safeIndex])

  const report = useMemo(
    () => buildRevenueReport(state.operations, period, { storeIds }),
    [state.operations, period, storeIds],
  )
  const previous = useMemo(
    () => buildRevenueReport(state.operations, previousPeriod, { storeIds }),
    [state.operations, previousPeriod, storeIds],
  )

  const delta = previous.total > 0 ? report.total / previous.total - 1 : null
  const maxMonth = Math.max(1, ...report.byMonth.map((m) => m.total))
  // Цвет закреплён за источником, поэтому легенда строится по тем источникам,
  // что реально есть в периоде, но без перекраски выживших при смене фильтра.
  const legend = report.bySource

  const shiftPeriod = (direction: -1 | 1) => {
    if (mode === 'year') {
      setYear((y) => y + direction)
      return
    }
    const limit = mode === 'quarter' ? 4 : 12
    const next = safeIndex + direction
    if (next < 1) {
      setYear((y) => y - 1)
      setIndex(mode === 'quarter' ? 12 : limit)
    } else if (next > limit) {
      setYear((y) => y + 1)
      setIndex(1)
    } else {
      setIndex(mode === 'quarter' ? next * 3 : next)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-bold">Выручка</h1>
          <p className="text-sm text-stone-500">
            Маркетплейсы, розница и поступления на расчётный счёт в одном месте
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select value={storeFilter} onValueChange={setStoreFilter}>
            <SelectTrigger className="w-44 bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все магазины</SelectItem>
              {state.stores.map((store) => (
                <SelectItem key={store.id} value={store.id}>
                  {store.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={mode} onValueChange={(value) => setMode(value as Mode)}>
            <SelectTrigger className="w-32 bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="year">Год</SelectItem>
              <SelectItem value="quarter">Квартал</SelectItem>
              <SelectItem value="month">Месяц</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" onClick={() => shiftPeriod(-1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-36 text-center text-sm font-medium">{period.label}</span>
            <Button variant="outline" size="icon" onClick={() => shiftPeriod(1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Главная цифра */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-medium text-stone-500">
              <TrendingUp className="h-4 w-4" />
              Выручка за {period.label.toLowerCase()}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums">{fmtMoney(report.total)}</div>
            {delta !== null && (
              <div
                className={
                  delta >= 0 ? 'mt-1 text-sm text-emerald-700' : 'mt-1 text-sm text-red-700'
                }
              >
                {delta >= 0 ? '+' : ''}
                {(delta * 100).toFixed(1)}% к прошлому периоду ({fmtMoney(previous.total)})
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-medium text-stone-500">
              <Landmark className="h-4 w-4" />
              Поступило на счёт
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold tabular-nums">{fmtMoney(report.bankInflow)}</div>
            <div className="mt-1 text-xs text-stone-500">
              Движение денег по расчётным счетам, не выручка
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-medium text-stone-500">
              <Wallet className="h-4 w-4" />
              Выплаты маркетплейсов
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold tabular-nums">
              {fmtMoney(report.excluded.marketplacePayouts)}
            </div>
            <div className="mt-1 text-xs text-stone-500">
              Уже посчитаны в выручке по отчётам — второй раз не складываются
            </div>
          </CardContent>
        </Card>
      </div>

      {report.warnings.map((warning) => (
        <Alert key={warning}>
          <Info className="h-4 w-4" />
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}

      {/* Помесячно */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">По месяцам</CardTitle>
        </CardHeader>
        <CardContent>
          {report.total === 0 ? (
            <div className="py-10 text-center text-sm text-stone-500">
              За этот период выручки нет. Подключите маркетплейсы или загрузите выписку банка.
            </div>
          ) : (
            <>
              <div className="flex items-end gap-2" style={{ height: CHART_HEIGHT }}>
                {report.byMonth.map((month) => {
                  // Порядок сегментов одинаков во всех месяцах: иначе при
                  // смене доли источники менялись бы местами и сравнить
                  // соседние столбцы было бы нельзя.
                  const segments = STACK_ORDER.filter((id) => month.bySource[id] > 0).map(
                    (id) => [id, month.bySource[id]] as const,
                  )
                  const hover = [
                    `${month.label}: ${fmtMoney(month.total)}`,
                    ...segments.map(([id, value]) => `${sourceLabel(id)}: ${fmtMoney(value)}`),
                  ].join('\n')
                  return (
                    <div
                      key={month.month}
                      className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                      title={hover}
                    >
                      <div
                        className="flex w-full max-w-14 flex-col-reverse justify-start gap-0.5"
                        style={{
                          height: `${Math.max(month.total > 0 ? 2 : 0, (month.total / maxMonth) * 100)}%`,
                        }}
                      >
                        {segments.map(([source, value], position) => (
                          <div
                            key={source}
                            className={
                              position === segments.length - 1 ? 'rounded-t-[4px]' : undefined
                            }
                            style={{
                              backgroundColor: sourceChartColor(source),
                              height: `${(value / month.total) * 100}%`,
                              minHeight: 2,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="mt-2 flex gap-2 text-[11px] text-stone-500">
                {report.byMonth.map((month) => (
                  <div key={month.month} className="min-w-0 flex-1 text-center">
                    {shortMonth(month.month)}
                  </div>
                ))}
              </div>
              {legend.length > 1 && (
                <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-stone-600">
                  {legend.map((item) => (
                    <span key={item.source} className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: sourceChartColor(item.source) }}
                      />
                      {item.name}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Таблица источников — она же текстовое представление диаграммы */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Откуда выручка</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Источник</TableHead>
                <TableHead className="text-right">Выручка</TableHead>
                <TableHead className="text-right">Доля</TableHead>
                <TableHead className="text-right">Операций</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.bySource.map((item) => (
                <TableRow key={item.source}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-sm"
                        style={{ backgroundColor: sourceChartColor(item.source) }}
                      />
                      {item.name}
                    </span>
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {fmtMoney(item.revenue)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-stone-600">
                    {(item.share * 100).toFixed(1)}%
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-stone-500">
                    {item.operations}
                  </TableCell>
                </TableRow>
              ))}
              {report.bySource.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-stone-500">
                    Источников выручки за период нет
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
