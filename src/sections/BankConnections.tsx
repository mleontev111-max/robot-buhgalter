import { useMemo, useRef, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FileUp, Landmark, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AppState, BankCredential, BankId, Operation } from '@/types'
import { BANKS, bankInfo } from '@/lib/banks'
import {
  apiRowsToOperations,
  parseBankStatement,
  statementToOperations,
  type BankApiRow,
  type ClassifyContext,
} from '@/lib/bankStatement'
import { fmtMoney } from '@/lib/tax'

const SERVER = (import.meta.env.VITE_SYNC_SERVER_URL ?? 'http://localhost:8787').replace(/\/+$/, '')
const today = () => new Date().toISOString().slice(0, 10)
const firstDay = () => `${new Date().getFullYear()}-01-01`
const uid = () => Math.random().toString(36).slice(2, 10)

const connectivityBadge = (bank: BankId) => {
  const info = bankInfo(bank)
  if (info.connectivity === 'api')
    return { label: 'API', className: 'bg-emerald-50 text-emerald-800' }
  if (info.connectivity === 'api_on_request')
    return { label: 'API по заявке', className: 'bg-amber-50 text-amber-800' }
  return { label: 'Файл выписки', className: 'bg-stone-100 text-stone-700' }
}

export default function BankConnections({
  state,
  setState,
}: {
  state: AppState
  setState: (updater: (prev: AppState) => AppState) => void
}) {
  const [dateFrom, setDateFrom] = useState(firstDay())
  const [dateTo, setDateTo] = useState(today())
  const [busy, setBusy] = useState<string | null>(null)
  const [accountChoices, setAccountChoices] = useState<Record<string, string[]>>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const [uploadTarget, setUploadTarget] = useState<{ storeId: string; bank: BankId } | null>(null)

  const credentials = state.bankCredentials ?? []
  const defaultStoreId = state.stores[0]?.id ?? ''

  /** ИНН предпринимателя — по нему распознаются переводы между своими счетами. */
  const classifyContext = useMemo<ClassifyContext>(() => {
    const inns = (state.organizations ?? []).map((o) => o.taxId).filter(Boolean)
    return { ownInn: inns[0] ?? undefined }
  }, [state.organizations])

  const update = (id: string, patch: Partial<BankCredential>) =>
    setState((p) => ({
      ...p,
      bankCredentials: (p.bankCredentials ?? []).map((c) =>
        c.id === id ? { ...c, ...patch, updatedAt: new Date().toISOString() } : c,
      ),
    }))

  const add = (bank: BankId) => {
    if (!defaultStoreId) {
      toast.error('Сначала заведите магазин в разделе «Мои организации»')
      return
    }
    const store = state.stores.find((s) => s.id === defaultStoreId)
    setState((p) => ({
      ...p,
      bankCredentials: [
        ...(p.bankCredentials ?? []),
        {
          id: `bank-${uid()}`,
          name: `${bankInfo(bank).name} — счёт`,
          storeId: defaultStoreId,
          organizationId: store?.organizationId,
          bank,
          apiKey: '',
          accountId: '',
          updatedAt: new Date().toISOString(),
        },
      ],
    }))
  }

  const remove = (id: string) =>
    setState((p) => ({
      ...p,
      bankCredentials: (p.bankCredentials ?? []).filter((c) => c.id !== id),
    }))

  const addOperations = (ops: Operation[], label: string) => {
    if (ops.length === 0) {
      toast.info(`${label}: поступлений за период не найдено`)
      return
    }
    setState((p) => ({ ...p, operations: [...ops, ...p.operations] }))
    const revenue = ops.filter((o) => o.flow === 'revenue').reduce((sum, o) => sum + o.revenue, 0)
    const payouts = ops
      .filter((o) => o.flow === 'marketplace_payout')
      .reduce((sum, o) => sum + o.revenue, 0)
    toast.success(
      `${label}: записей ${ops.length}. Выручка ${fmtMoney(revenue)}` +
        (payouts > 0 ? `, выплаты маркетплейсов ${fmtMoney(payouts)} (в выручку не входят)` : ''),
    )
  }

  const loadAccounts = async (credential: BankCredential) => {
    setBusy(credential.id)
    try {
      const res = await fetch(`${SERVER}/api/bank/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bank: credential.bank, apiKey: credential.apiKey }),
      })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error)
      const ids: string[] = (data.accounts ?? []).map((a: { accountId: string }) => a.accountId)
      setAccountChoices((prev) => ({ ...prev, [credential.id]: ids }))
      if (ids.length === 1) update(credential.id, { accountId: ids[0] })
      toast.success(`Счетов найдено: ${ids.length}`)
    } catch (e) {
      toast.error(String((e as Error).message ?? e))
    } finally {
      setBusy(null)
    }
  }

  const syncBank = async (credential: BankCredential) => {
    setBusy(credential.id)
    try {
      const res = await fetch(`${SERVER}/api/bank/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bank: credential.bank,
          apiKey: credential.apiKey,
          accountId: credential.accountId,
          dateFrom,
          dateTo,
        }),
      })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error)
      const ops = apiRowsToOperations(
        (data.rows ?? []) as BankApiRow[],
        {
          storeId: credential.storeId,
          bank: credential.bank,
          organizationId: credential.organizationId,
        },
        classifyContext,
      )
      addOperations(ops, bankInfo(credential.bank).name)
      update(credential.id, {
        lastSyncAt: new Date().toISOString(),
        lastSyncCoverage: { dateFrom, dateTo, operationCount: ops.length, complete: true },
      })
    } catch (e) {
      toast.error(String((e as Error).message ?? e))
    } finally {
      setBusy(null)
    }
  }

  const onFile = async (file: File) => {
    if (!uploadTarget) return
    try {
      const buffer = await file.arrayBuffer()
      let text = new TextDecoder('utf-8').decode(buffer)
      // Банки чаще выгружают файл в кодировке Windows-1251.
      if (text.includes('\uFFFD')) text = new TextDecoder('windows-1251').decode(buffer)
      const parsed = parseBankStatement(text, classifyContext)
      const ops = statementToOperations(parsed, {
        storeId: uploadTarget.storeId,
        bank: uploadTarget.bank,
      })
      if (parsed.problems.length > 0) {
        toast.warning(`Пропущено строк: ${parsed.problems.length}`)
      }
      addOperations(ops, `Выписка ${bankInfo(uploadTarget.bank).name}`)
    } catch (e) {
      toast.error(String((e as Error).message ?? e))
    } finally {
      setUploadTarget(null)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold">Банк и выписки</h1>
        <p className="text-sm text-stone-500">
          Поступления на расчётный счёт: сторонние платежи, эквайринг розницы и выплаты
          маркетплейсов
        </p>
      </div>

      <Alert>
        <ShieldCheck className="h-4 w-4" />
        <AlertDescription>
          Робот только читает выписку и никогда не создаёт платежей. Выпускайте токен{' '}
          <b>только на чтение</b> — в Точке это разрешения ReadStatements и ReadAccounts. Если банк
          выдал токену платёжные права, отзовите его и выпустите новый. Пароль для шифрования
          токенов задаётся в разделе «Подключения API».
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Период загрузки</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div>
            <Label className="text-xs">С</Label>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-40"
            />
          </div>
          <div>
            <Label className="text-xs">По</Label>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-40"
            />
          </div>
          <div className="text-xs text-stone-500">
            {classifyContext.ownInn
              ? `ИНН для распознавания своих переводов: ${classifyContext.ownInn}`
              : 'Укажите ИНН в разделе «Мои организации» — тогда переводы между своими счетами не попадут в выручку'}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {BANKS.map((bank) => {
          const badge = connectivityBadge(bank.id)
          const mine = credentials.filter((c) => c.bank === bank.id)
          return (
            <Card key={bank.id}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <span
                    className="h-3 w-3 rounded-sm"
                    style={{ backgroundColor: bank.color }}
                    aria-hidden
                  />
                  {bank.name}
                  <Badge variant="secondary" className={badge.className}>
                    {badge.label}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <ol className="list-inside list-decimal space-y-0.5 text-xs text-stone-600">
                  {bank.howTo.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                {bank.caveat && (
                  <div className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                    {bank.caveat}
                  </div>
                )}

                {mine.map((credential) => (
                  <div key={credential.id} className="space-y-2 rounded-lg border p-3">
                    <div className="flex items-center gap-2">
                      <Input
                        value={credential.name ?? ''}
                        onChange={(e) => update(credential.id, { name: e.target.value })}
                        placeholder="Название счёта"
                        className="h-8"
                      />
                      <Select
                        value={credential.storeId}
                        onValueChange={(value) => update(credential.id, { storeId: value })}
                      >
                        <SelectTrigger className="h-8 w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {state.stores.map((store) => (
                            <SelectItem key={store.id} value={store.id}>
                              {store.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => remove(credential.id)}
                        aria-label="Удалить подключение"
                      >
                        <Trash2 className="h-4 w-4 text-red-600" />
                      </Button>
                    </div>

                    {bank.connectivity === 'api' && (
                      <>
                        <div>
                          <Label className="text-xs">{bank.tokenLabel}</Label>
                          <Input
                            type="password"
                            value={credential.apiKey}
                            onChange={(e) => update(credential.id, { apiKey: e.target.value })}
                            placeholder="Вставьте токен только на чтение"
                            className="h-8 font-mono text-xs"
                          />
                        </div>
                        <div className="flex items-end gap-2">
                          <div className="flex-1">
                            <Label className="text-xs">{bank.accountIdLabel}</Label>
                            {accountChoices[credential.id]?.length ? (
                              <Select
                                value={credential.accountId ?? ''}
                                onValueChange={(value) =>
                                  update(credential.id, { accountId: value })
                                }
                              >
                                <SelectTrigger className="h-8">
                                  <SelectValue placeholder="Выберите счёт" />
                                </SelectTrigger>
                                <SelectContent>
                                  {accountChoices[credential.id].map((accountId) => (
                                    <SelectItem key={accountId} value={accountId}>
                                      {accountId}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                value={credential.accountId ?? ''}
                                onChange={(e) =>
                                  update(credential.id, { accountId: e.target.value })
                                }
                                className="h-8 font-mono text-xs"
                              />
                            )}
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!credential.apiKey || busy === credential.id}
                            onClick={() => loadAccounts(credential)}
                          >
                            {busy === credential.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              'Загрузить счета'
                            )}
                          </Button>
                        </div>
                        <Button
                          size="sm"
                          className="w-full"
                          disabled={!credential.apiKey || !credential.accountId || busy !== null}
                          onClick={() => syncBank(credential)}
                        >
                          <RefreshCw className="mr-2 h-4 w-4" />
                          Загрузить выписку за период
                        </Button>
                      </>
                    )}

                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => {
                        setUploadTarget({ storeId: credential.storeId, bank: bank.id })
                        fileInput.current?.click()
                      }}
                    >
                      <FileUp className="mr-2 h-4 w-4" />
                      Загрузить файл выписки (.txt для 1С)
                    </Button>

                    {credential.lastSyncAt && (
                      <div className="text-[11px] text-stone-500">
                        Последняя загрузка:{' '}
                        {new Date(credential.lastSyncAt).toLocaleString('ru-RU')}
                        {credential.lastSyncCoverage
                          ? ` · записей ${credential.lastSyncCoverage.operationCount}`
                          : ''}
                      </div>
                    )}
                  </div>
                ))}

                <Button variant="outline" size="sm" onClick={() => add(bank.id)}>
                  <Landmark className="mr-2 h-4 w-4" />
                  Добавить счёт
                </Button>
              </CardContent>
            </Card>
          )
        })}
      </div>

      <input
        ref={fileInput}
        type="file"
        accept=".txt,.1c,text/plain"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void onFile(file)
        }}
      />
    </div>
  )
}
