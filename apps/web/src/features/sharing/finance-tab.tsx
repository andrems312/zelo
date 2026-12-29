import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Table2, Wallet } from 'lucide-react';
import { CATEGORIES, formatMoney, type FinanceSummary } from '@zelo/shared';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { financeQuery } from './queries';

/*
 * Cores dos gráficos: duas séries (preventiva e corretiva), validadas para daltonismo
 * (ΔE 8,9 no par adjacente). A laranja fica abaixo de 3:1 no fundo branco, por isso
 * todo gráfico tem legenda, rótulos de valor no tooltip e a visão em tabela.
 */
const SERIES = {
  preventive: { label: 'Preventiva (do plano)', color: '#1f8a70' },
  corrective: { label: 'Corretiva / avulsa', color: '#f47230' },
} as const;

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** "R$ 1,2 mil" para os eixos; o valor exato aparece no tooltip e na tabela. */
function compactMoney(cents: number) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(cents / 100);
}

/** Divide o eixo em até 4 passos "redondos" (1, 2 ou 5 vezes uma potência de 10). */
function niceTicks(value: number) {
  const target = Math.max(value, 100_00) / 4;
  const pow = 10 ** Math.floor(Math.log10(target));
  const step = ([1, 2, 5, 10].find((m) => m * pow >= target) ?? 10) * pow;
  const count = Math.ceil(value / step) || 1;
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

interface Column {
  key: string;
  label: string;
  longLabel: string;
  preventiveCents: number;
  correctiveCents: number;
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-stone-600">
      {Object.values(SERIES).map((s) => (
        <li key={s.label} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/** Barras empilhadas (preventiva embaixo, corretiva em cima) com tooltip por coluna. */
function StackedBars({ columns, title }: { columns: Column[]; title: string }) {
  const [active, setActive] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const tooltipId = useId();
  const ticks = niceTicks(Math.max(...columns.map((c) => c.preventiveCents + c.correctiveCents)));
  const max = ticks.at(-1)!;
  const HEIGHT = 180;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Legend />
        <button
          type="button"
          onClick={() => setAsTable((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-stone-600 hover:bg-stone-100"
          aria-pressed={asTable}
        >
          {asTable ? <BarChart3 className="size-4" aria-hidden /> : <Table2 className="size-4" aria-hidden />}
          {asTable ? 'Ver gráfico' : 'Ver tabela'}
        </button>
      </div>

      {asTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="border-b border-stone-200 text-left text-xs text-stone-500">
                <th scope="col" className="py-2 pr-3 font-medium">Período</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Preventiva</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Corretiva</th>
                <th scope="col" className="py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {columns.map((c) => (
                <tr key={c.key} className="border-b border-stone-100">
                  <th scope="row" className="py-2 pr-3 text-left font-medium text-stone-800">{c.longLabel}</th>
                  <td className="py-2 pr-3 text-right text-stone-700">{formatMoney(c.preventiveCents)}</td>
                  <td className="py-2 pr-3 text-right text-stone-700">{formatMoney(c.correctiveCents)}</td>
                  <td className="py-2 text-right font-semibold text-stone-900">
                    {formatMoney(c.preventiveCents + c.correctiveCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex gap-2 pt-3" role="group" aria-label={title}>
          {/* Eixo Y */}
          <div className="relative w-14 shrink-0 text-right text-[11px] text-stone-500 tabular-nums" style={{ height: HEIGHT }} aria-hidden>
            {ticks.map((t) => (
              <span key={t} className="absolute right-0 -translate-y-1/2" style={{ bottom: (t / max) * HEIGHT - 0 }}>
                {compactMoney(t)}
              </span>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height: HEIGHT }} onMouseLeave={() => setActive(null)}>
              {ticks.map((t) => (
                <div
                  key={t}
                  className={cn('absolute inset-x-0 border-t', t === 0 ? 'border-stone-300' : 'border-stone-100')}
                  style={{ bottom: (t / max) * HEIGHT }}
                  aria-hidden
                />
              ))}
              <div className="absolute inset-0 flex items-end gap-[2px]">
                {columns.map((c, i) => {
                  const total = c.preventiveCents + c.correctiveCents;
                  const prevH = (c.preventiveCents / max) * HEIGHT;
                  const corrH = (c.correctiveCents / max) * HEIGHT;
                  const isActive = active === i;
                  return (
                    <button
                      key={c.key}
                      type="button"
                      className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
                      onMouseEnter={() => setActive(i)}
                      onFocus={() => setActive(i)}
                      onBlur={() => setActive(null)}
                      aria-label={`${c.longLabel}: total ${formatMoney(total)}, preventiva ${formatMoney(c.preventiveCents)}, corretiva ${formatMoney(c.correctiveCents)}`}
                      aria-describedby={isActive ? tooltipId : undefined}
                    >
                      <span
                        className={cn('absolute inset-0 rounded-sm transition-colors', isActive && 'bg-stone-100/70')}
                        aria-hidden
                      />
                      <span className="relative flex w-full max-w-9 flex-col items-stretch" aria-hidden>
                        {corrH > 0 && (
                          <span
                            className="rounded-t-[4px]"
                            style={{ height: Math.max(corrH, 2), background: SERIES.corrective.color }}
                          />
                        )}
                        {corrH > 0 && prevH > 0 && <span className="h-[2px] bg-white" />}
                        {prevH > 0 && (
                          <span
                            className={cn(corrH > 0 ? '' : 'rounded-t-[4px]')}
                            style={{ height: Math.max(prevH, 2), background: SERIES.preventive.color }}
                          />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {active !== null && columns[active] && (
                <ChartTooltip
                  id={tooltipId}
                  column={columns[active]}
                  leftPercent={((active + 0.5) / columns.length) * 100}
                />
              )}
            </div>
            <div className="mt-1.5 flex gap-[2px] text-center text-[11px] text-stone-500" aria-hidden>
              {columns.map((c, i) => (
                <span
                  key={c.key}
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    // Com muitas colunas no celular, mostra só um rótulo sim, outro não.
                    columns.length > 8 && i % 2 === 1 && 'invisible sm:visible',
                  )}
                >
                  {c.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ChartTooltip({ id, column, leftPercent }: { id: string; column: Column; leftPercent: number }) {
  const total = column.preventiveCents + column.correctiveCents;
  const alignRight = leftPercent > 70;
  const alignLeft = leftPercent < 30;
  return (
    <div
      id={id}
      role="tooltip"
      className={cn(
        'pointer-events-none absolute top-0 z-10 w-max min-w-44 rounded-lg bg-white px-3 py-2 text-[13px] shadow-pop ring-1 ring-stone-200',
        alignRight ? '-translate-x-full' : alignLeft ? '' : '-translate-x-1/2',
      )}
      style={{ left: `${leftPercent}%` }}
    >
      <p className="font-semibold text-stone-900">{column.longLabel}</p>
      <dl className="mt-1 space-y-0.5 tabular-nums">
        {(['preventive', 'corrective'] as const).map((k) => (
          <div key={k} className="flex items-center justify-between gap-4">
            <dt className="inline-flex items-center gap-1.5 text-stone-600">
              <span className="size-2 rounded-[2px]" style={{ background: SERIES[k].color }} aria-hidden />
              {k === 'preventive' ? 'Preventiva' : 'Corretiva'}
            </dt>
            <dd className="text-stone-900">{formatMoney(k === 'preventive' ? column.preventiveCents : column.correctiveCents)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-stone-100 pt-0.5 font-semibold">
          <dt className="text-stone-700">Total</dt>
          <dd className="text-stone-900">{formatMoney(total)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Ranking com barra horizontal de uma cor só: o comprimento é o que importa, não a cor. */
function RankList({ items }: { items: { key: string; label: React.ReactNode; cents: number; count: number }[] }) {
  const max = Math.max(...items.map((i) => i.cents), 1);
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-stone-800">{item.label}</span>
            <span className="shrink-0 font-semibold text-stone-900 tabular-nums">{formatMoney(item.cents)}</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-2 flex-1 rounded-full bg-stone-100">
              <div
                className="h-2 rounded-full"
                style={{ width: `${Math.max((item.cents / max) * 100, 1.5)}%`, background: SERIES.preventive.color }}
              />
            </div>
            <span className="w-16 shrink-0 text-right text-xs text-stone-500">
              {item.count} {item.count === 1 ? 'serviço' : 'serviços'}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: React.ReactNode }) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-[13px] text-stone-500">{label}</p>
      <p className="mt-1 text-2xl font-bold tracking-tight text-stone-900 tabular-nums">{value}</p>
      {detail && <p className="mt-1 text-[13px] text-stone-500">{detail}</p>}
    </Card>
  );
}

function columnsFor(f: FinanceSummary): Column[] {
  if (f.year !== null) {
    return f.byMonth.map((m) => ({
      key: String(m.month),
      label: MONTHS[m.month - 1]!,
      longLabel: `${MONTHS[m.month - 1]} de ${f.year}`,
      preventiveCents: m.preventiveCents,
      correctiveCents: m.correctiveCents,
    }));
  }
  // Anos sem gasto também aparecem, para não esconder buracos no histórico.
  const first = f.byYear[0]?.year;
  const last = f.byYear.at(-1)?.year;
  if (first === undefined || last === undefined) return [];
  const from = Math.max(first, last - 11);
  return Array.from({ length: last - from + 1 }, (_, i) => {
    const year = from + i;
    const y = f.byYear.find((r) => r.year === year);
    return {
      key: String(year),
      label: String(year),
      longLabel: String(year),
      preventiveCents: y?.preventiveCents ?? 0,
      correctiveCents: y?.correctiveCents ?? 0,
    };
  });
}

/**
 * Análise dos serviços do histórico: preventivo x corretivo, por tipo de serviço e por prestador.
 * Fica dentro da aba Gastos, abaixo do panorama financeiro.
 */
export function ServiceAnalysis({ propertyId, year: selectedYear }: { propertyId: string; year: number }) {
  const [allYears, setAllYears] = useState(false);
  const year = allYears ? null : selectedYear;
  const finance = useQuery(financeQuery(propertyId, year));

  if (finance.isPending) {
    return (
      <div className="flex justify-center py-10 text-brand-700">
        <Spinner className="size-6" label="Carregando serviços" />
      </div>
    );
  }
  if (finance.isError) return <Alert tone="error">{errorMessage(finance.error)}</Alert>;

  const f = finance.data;
  const columns = columnsFor(f);
  const preventiveShare = f.totalCents > 0 ? Math.round((f.preventiveCents / f.totalCents) * 100) : null;
  const withCost = f.count - f.withoutCost;

  return (
    <section className="space-y-4" aria-labelledby="service-analysis">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="service-analysis" className="text-lg font-semibold text-stone-900">
            Análise dos serviços
          </h2>
          <p className="text-sm text-stone-500">Manutenções, consertos e reformas registrados no Histórico.</p>
        </div>
        <div className="inline-flex rounded-lg bg-stone-100 p-0.5 text-[13px] font-medium" role="group" aria-label="Período da análise">
          {[
            [false, String(selectedYear)],
            [true, 'Todos os anos'],
          ].map(([value, label]) => (
            <button
              key={String(label)}
              type="button"
              aria-pressed={allYears === value}
              onClick={() => setAllYears(value as boolean)}
              className={cn('rounded-md px-3 py-1.5', allYears === value ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {f.count === 0 ? (
        <Card>
          <EmptyState icon={Wallet} title={year ? `Nenhum serviço registrado em ${year}` : 'Nenhum serviço registrado ainda'}>
            Ao registrar um serviço ou concluir uma manutenção, informe o valor pago: ele entra aqui e no total do ano.
          </EmptyState>
        </Card>
      ) : (
        <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={year ? `Em serviços em ${year}` : 'Em serviços, no total'} value={formatMoney(f.totalCents)} />
        <Stat
          label="Em manutenção preventiva"
          value={preventiveShare === null ? '—' : `${preventiveShare}%`}
          detail={formatMoney(f.preventiveCents)}
        />
        <Stat
          label="Serviços"
          value={String(f.count)}
          detail={f.withoutCost > 0 ? `${f.withoutCost} sem valor informado` : 'todos com valor'}
        />
        <Stat label="Média por serviço" value={withCost > 0 ? formatMoney(Math.round(f.totalCents / withCost)) : '—'} detail="entre os com valor" />
      </div>

      <Card>
        <CardHeader
          title={year ? `Gastos mês a mês em ${year}` : 'Gastos por ano'}
          description="Preventiva é o que estava no plano; corretiva são reparos e serviços avulsos. Cuidar antes costuma sair mais barato."
        />
        <div className="p-5 sm:p-6">
          {f.totalCents === 0 ? (
            <p className="text-sm text-stone-500">Nenhum serviço com valor neste período.</p>
          ) : (
            <StackedBars columns={columns} title={year ? `Gastos mês a mês em ${year}` : 'Gastos por ano'} />
          )}
        </div>
      </Card>

      {f.totalCents > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Por tipo de serviço" />
            <div className="p-5 sm:p-6">
              <RankList
                items={f.byCategory.map((c) => ({
                  key: c.category,
                  label: CATEGORIES[c.category],
                  cents: c.totalCents,
                  count: c.count,
                }))}
              />
            </div>
          </Card>
          <Card>
            <CardHeader title="Por prestador" description="Quem mais recebeu no período." />
            <div className="p-5 sm:p-6">
              <RankList
                items={f.byProvider
                  .filter((p) => p.providerName !== null)
                  .map((p) => ({ key: p.providerName!, label: p.providerName, cents: p.totalCents, count: p.count }))}
              />
              {(() => {
                const none = f.byProvider.find((p) => p.providerName === null);
                if (!none) return null;
                return (
                  <p className="mt-4 text-[13px] text-stone-500">
                    Mais {formatMoney(none.totalCents)} em {none.count} {none.count === 1 ? 'serviço' : 'serviços'} sem
                    prestador informado.
                  </p>
                );
              })()}
            </div>
          </Card>
        </div>
      )}
        </>
      )}
    </section>
  );
}
