import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileBarChart } from 'lucide-react';
import { HEALTH_AREA_LABELS, HEALTH_LEVELS, todayIn, type HealthArea, type HealthLevel } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { SelectField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatIsoDate } from '@/features/properties/ui';
import { monthlyReportPdfUrl, monthlyReportQuery } from './queries';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export function monthName(month: string) {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1]} de ${y}`;
}
/** Os últimos 12 meses, do atual para trás. */
function recentMonths(today: string) {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

export const DOT: Record<HealthLevel, string> = {
  ok: 'bg-emerald-500',
  attention: 'bg-amber-400',
  urgent: 'bg-red-500',
  empty: 'bg-stone-300',
};

export function ReportButton({ buildingId, buildingName, size = 'sm' }: { buildingId: string; buildingName: string; size?: 'sm' | 'md' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size={size} onClick={() => setOpen(true)}>
        <FileBarChart className="size-4" aria-hidden /> Relatório do mês
      </Button>
      {open && <ReportDialog buildingId={buildingId} buildingName={buildingName} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Prévia do relatório mensal e o PDF para mandar ao conselho ou anexar à prestação de contas. */
export function ReportDialog({ buildingId, buildingName, onClose }: { buildingId: string; buildingName: string; onClose: () => void }) {
  const today = todayIn();
  const months = recentMonths(today);
  const [month, setMonth] = useState(months[0]!);
  const report = useQuery(monthlyReportQuery(buildingId, month));
  const r = report.data;
  const areas = r ? (Object.keys(HEALTH_AREA_LABELS) as HealthArea[]).filter((a) => r.weeks.some((w) => w.levels[a])) : [];

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Relatório mensal · ${buildingName}`}
      description="A saúde vem dos retratos semanais guardados pelo Zelo, que não são editados depois. Cada parte respeita o que você pode ver no edifício."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
          <a href={monthlyReportPdfUrl(buildingId, month)} className={buttonClass({})} download>
            <Download className="size-4" aria-hidden /> Baixar PDF
          </a>
        </>
      }
    >
      <SelectField label="Mês" value={month} onChange={(e) => setMonth(e.target.value)}>
        {months.map((m) => (
          <option key={m} value={m}>
            {monthName(m)}
          </option>
        ))}
      </SelectField>
      <div className="mt-4">
        {report.isPending ? (
          <div className="flex justify-center py-8 text-brand-700">
            <Spinner className="size-6" label="Montando o relatório" />
          </div>
        ) : report.isError ? (
          <Alert tone="error">{errorMessage(report.error)}</Alert>
        ) : (
          <div className="space-y-4 text-sm">
            <section>
              <h3 className="mb-1.5 font-semibold text-stone-900">Saúde do edifício</h3>
              {r!.weeks.length === 0 ? (
                <p className="text-stone-500">Ainda não há retratos semanais neste mês.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="text-[13px]">
                    <thead>
                      <tr>
                        <th className="pr-3 text-left font-medium text-stone-500">Área</th>
                        {r!.weeks.map((w) => (
                          <th key={w.periodStart} className="px-1.5 font-medium text-stone-500">
                            {formatIsoDate(w.periodStart, false)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {areas.map((a) => (
                        <tr key={a}>
                          <td className="py-0.5 pr-3 text-stone-700">{HEALTH_AREA_LABELS[a]}</td>
                          {r!.weeks.map((w) => {
                            const level = w.levels[a];
                            return (
                              <td key={w.periodStart} className="text-center">
                                <span
                                  className={cn('inline-block size-3 rounded-full', level ? DOT[level] : 'ring-1 ring-stone-200')}
                                  title={level ? HEALTH_LEVELS[level] : 'Sem retrato'}
                                />
                                <span className="sr-only">{level ? HEALTH_LEVELS[level] : 'sem dado'}</span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {r!.worsened.length > 0 && (
                <p className="mt-1.5 text-red-800">Pioraram no mês: {r!.worsened.map((a) => HEALTH_AREA_LABELS[a]).join(', ')}.</p>
              )}
              {r!.improved.length > 0 && (
                <p className="mt-1 text-emerald-800">Melhoraram no mês: {r!.improved.map((a) => HEALTH_AREA_LABELS[a]).join(', ')}.</p>
              )}
            </section>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {r!.services && <Fact label="Serviços no mês" value={r!.services.length} />}
              {r!.issues && <Fact label="Solicitações abertas no mês" value={r!.issues.opened} />}
              {r!.issues && <Fact label="Concluídas no mês" value={r!.issues.closed} />}
              {r!.issues && <Fact label="Em aberto no fim" value={r!.issues.openAtEnd} />}
              {r!.documents && <Fact label="Documentos vencidos" value={r!.documents.filter((d) => d.expired).length} />}
              {r!.meetings && <Fact label="Assembleias" value={r!.meetings.length} />}
            </dl>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Fact({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-stone-50 p-2.5 ring-1 ring-stone-200 ring-inset">
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="text-lg font-bold text-stone-900 tabular-nums">{value}</dd>
    </div>
  );
}
