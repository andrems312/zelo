import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip, FileClock, Plus, ShieldCheck, ShieldAlert } from 'lucide-react';
import { RECORD_KINDS, formatMoney, todayIn, type IntegrityReport, type ServiceRecord } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { CategoryIcon, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { ImportLink, OriginChip } from '@/features/imports/ui';
import { ownershipQuery } from '@/features/sharing/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { recordsQuery, useVerifyIntegrity } from './queries';
import { NewRecordDialog, RecordDialog } from './record-dialog';
import { SealBadge, shortHash } from './seal';

const ISSUE_TEXT: Record<IntegrityReport['problems'][number]['issue'], string> = {
  content_changed: 'o conteúdo foi alterado depois do selo',
  chain_broken: 'a sequência foi quebrada (registro removido ou fora de ordem antes dele)',
  file_changed: 'um arquivo foi trocado',
  file_missing: 'um arquivo sumiu',
};

/**
 * Linha do tempo de tudo o que foi feito no imóvel. `historyOnly`: quem vendeu o imóvel e vê só o
 * histórico até a venda (sem conferir a cadeia inteira, que inclui o que veio depois).
 */
export function HistoryTab({
  propertyId,
  canEdit,
  historyOnly = false,
}: {
  propertyId: string;
  canEdit: boolean;
  historyOnly?: boolean;
}) {
  const records = useQuery(recordsQuery(propertyId));
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const verify = useVerifyIntegrity(propertyId);
  const ownership = useQuery(ownershipQuery(propertyId));
  // Instantes em que o imóvel mudou de dono: separam os períodos de propriedade.
  const transfers = (ownership.data ?? [])
    .filter((e) => e.kind === 'transferred')
    .map((e) => new Date(e.at).getTime())
    .sort((a, b) => a - b);
  /**
   * Período de quem registrou o serviço (0 = 1º proprietário), pelo instante do registro, não pela
   * data do serviço: um serviço antigo lançado pelo dono novo continua sendo do período dele.
   */
  const periodOf = (r: ServiceRecord) => transfers.filter((at) => at <= new Date(r.createdAt).getTime()).length;
  /** A data informada é anterior à compra de quem registrou (ex.: o dono novo lançando um serviço antigo). */
  const retroactive = (r: ServiceRecord, period: number) =>
    period > 0 && r.performedOn < todayIn(undefined, new Date(transfers[period - 1]!));
  const periodBadge = (r: ServiceRecord) => {
    if (transfers.length === 0) return null;
    const period = periodOf(r);
    if (retroactive(r, period)) return `registrado pelo ${period + 1}º proprietário`;
    return period < transfers.length ? `${period + 1}º proprietário` : null;
  };

  const { byYear, total, spent } = useMemo(() => {
    const list = records.data ?? [];
    const valid = list.filter((r) => !r.voided);
    const groups = new Map<string, ServiceRecord[]>();
    for (const r of list) {
      const y = r.performedOn.slice(0, 4);
      groups.set(y, [...(groups.get(y) ?? []), r]);
    }
    return {
      byYear: [...groups.entries()],
      total: valid.length,
      spent: valid.reduce((sum, r) => sum + (r.costCents ?? 0), 0),
    };
  }, [records.data]);

  if (records.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando histórico" />
      </div>
    );
  }
  if (records.isError) return <Alert tone="error">{errorMessage(records.error)}</Alert>;

  const report = verify.data;
  const titles = new Map(records.data.map((r) => [r.id, r.title]));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {total === 0 ? (
            'Nenhum serviço registrado ainda.'
          ) : (
            <>
              <strong className="font-semibold text-stone-900">{total}</strong> {total === 1 ? 'serviço registrado' : 'serviços registrados'}
              {spent > 0 && (
                <>
                  {' · '}
                  <strong className="font-semibold text-stone-900">{formatMoney(spent)}</strong> investidos
                </>
              )}
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          {!historyOnly && records.data.some((r) => r.seal) && (
            <Button variant="ghost" size="sm" loading={verify.isPending} onClick={() => verify.mutate()}>
              <ShieldCheck className="size-4" aria-hidden /> Verificar integridade
            </Button>
          )}
          {canEdit && <ImportLink propertyId={propertyId} kind="servicos" />}
          {canEdit && (
            <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden /> Registrar serviço
            </Button>
          )}
        </div>
      </div>

      {verify.isError && <Alert tone="error" className="mb-4">{errorMessage(verify.error)}</Alert>}
      {report &&
        (report.ok ? (
          <Alert tone="success" className="mb-4" title="Tudo confere">
            {report.records} {report.records === 1 ? 'registro selado' : 'registros selados'} e {report.files}{' '}
            {report.files === 1 ? 'arquivo conferido' : 'arquivos conferidos'} agora, um a um. Nada foi alterado desde que
            foi selado.
            {report.headHash && (
              <span className="mt-1 block">
                Impressão digital do histórico: <code className="font-mono text-xs">{shortHash(report.headHash)}</code>
              </span>
            )}
          </Alert>
        ) : (
          <Alert tone="error" className="mb-4" title="Encontramos divergências">
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {report.problems.map((p, i) => (
                <li key={i}>
                  Registro nº {p.seq} ({titles.get(p.recordId) ?? 'removido'}): {ISSUE_TEXT[p.issue]}
                  {p.detail ? ` (${p.detail})` : ''}.
                </li>
              ))}
            </ul>
            <span className="mt-2 flex items-center gap-1.5 text-xs">
              <ShieldAlert className="size-3.5" aria-hidden /> Fale com o suporte para investigar.
            </span>
          </Alert>
        ))}

      {records.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={FileClock}
            title="O histórico do imóvel começa aqui"
            action={
              canEdit && (
                <Button onClick={() => setCreating(true)}>
                  <Plus className="size-4" aria-hidden /> Registrar serviço
                </Button>
              )
            }
          >
            Cada manutenção concluída entra aqui sozinha. Registre também consertos e reformas, com fotos e nota fiscal:
            é a prova de que o imóvel foi bem cuidado.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          {byYear.map(([year, list]) => (
            <section key={year} aria-labelledby={`year-${year}`}>
              <h2 id={`year-${year}`} className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                {year} · {list.length}
              </h2>
              <Card>
                <ul className="divide-y divide-stone-100">
                  {list.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setOpenId(r.id)}
                        className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50/70 sm:px-5"
                      >
                        <CategoryIcon category={r.category} className={cn(r.voided && 'opacity-50')} />
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate font-medium', r.voided ? 'text-stone-400 line-through' : 'text-stone-900')}>
                            {r.title}
                          </span>
                          <span className="mt-0.5 block text-sm text-stone-500">
                            {[
                              r.kind && RECORD_KINDS[r.kind],
                              formatIsoDate(r.performedOn),
                              r.equipmentName ?? r.room?.name,
                              r.providerName,
                              r.costCents !== null ? formatMoney(r.costCents) : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                            {periodBadge(r) && (
                              <span className="ml-1.5 inline-flex rounded-full bg-stone-100 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-stone-600">
                                {periodBadge(r)}
                              </span>
                            )}
                            {r.attachments.length > 0 && (
                              <span className="ml-1.5 inline-flex items-center gap-0.5 whitespace-nowrap">
                                <Paperclip className="size-3.5" aria-label="Arquivos:" /> {r.attachments.length}
                              </span>
                            )}
                            {r.origin !== 'manual' && (
                              <span className="ml-1.5">
                                <OriginChip origin={r.origin} />
                              </span>
                            )}
                          </span>
                        </span>
                        <SealBadge record={r} compact />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      )}

      <RecordDialog recordId={openId} onClose={() => setOpenId(null)} />
      <NewRecordDialog propertyId={propertyId} open={creating} onClose={() => setCreating(false)} />
    </>
  );
}
