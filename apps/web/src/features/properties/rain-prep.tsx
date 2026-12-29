import { CloudRain } from 'lucide-react';
import { rainPrep, type MaintenanceTask, type RainPrep } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useUpdateTask } from './queries';

/**
 * Preparo para as chuvas, no plano. Vem do calendário de chuvas por estado embutido no
 * Zelo (sem previsão do tempo nem serviço externo): até 120 dias antes do início, mostra o
 * que vence durante as chuvas e oferece antecipar.
 */
export function RainPrepCard({
  state,
  tasks,
  today,
  canEdit,
}: {
  state: string | null;
  tasks: MaintenanceTask[];
  today: string;
  canEdit: boolean;
}) {
  const prep = rainPrep(state, today, tasks);
  if (!prep) return null;
  const months = Math.round(prep.daysToStart / 30);
  const when = prep.daysToStart <= 31 ? `em ${prep.daysToStart} dias` : `em cerca de ${months} ${months === 1 ? 'mês' : 'meses'}`;
  return (
    <Card className="p-4 sm:p-5">
      <section aria-labelledby="rain-prep-title">
        <div className="flex items-start gap-3">
          <CloudRain className="mt-0.5 size-5 shrink-0 text-sky-700" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 id="rain-prep-title" className="font-medium text-stone-900">
              As chuvas começam {when}
            </h2>
            <p className="mt-0.5 text-sm text-stone-600">
              Em {state}, a época de chuvas costuma ir de {prep.label}. {prep.season.note ? `${prep.season.note} ` : ''}
              {prep.toAnticipate.length
                ? 'Vale fazer antes:'
                : 'O que protege o imóvel da chuva já está marcado para antes.'}
            </p>
            {prep.toAnticipate.length > 0 && (
              <ul className="mt-3 divide-y divide-stone-100 rounded-lg border border-stone-200">
                {prep.toAnticipate.map((t) => (
                  <AnticipateRow key={t.id} item={t} canEdit={canEdit} />
                ))}
              </ul>
            )}
            {prep.ready.length > 0 && (
              <p className="mt-2 text-xs text-stone-500">
                Já antes das chuvas: {prep.ready.map((t) => `${t.title} (${formatDate(t.nextDueDate)})`).join(', ')}.
              </p>
            )}
            <p className="mt-2 text-xs text-stone-400">Referência aproximada por estado, não é previsão do tempo.</p>
          </div>
        </div>
      </section>
    </Card>
  );
}

function AnticipateRow({ item, canEdit }: { item: RainPrep['toAnticipate'][number]; canEdit: boolean }) {
  const update = useUpdateTask(item.id);
  const toast = useToast();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      <span className="min-w-0 flex-1 text-sm">
        <span className="block font-medium text-stone-900">{item.title}</span>
        <span className="text-stone-500">Marcada para {formatDate(item.nextDueDate)}, já com chuva</span>
      </span>
      {canEdit && (
        <Button
          size="sm"
          variant="secondary"
          disabled={update.isPending}
          onClick={() =>
            update.mutate(
              { nextDueDate: item.suggested },
              {
                onSuccess: () => toast.success(`${item.title}: antecipada para ${formatDate(item.suggested)}.`),
                onError: (e) => toast.error(errorMessage(e)),
              },
            )
          }
        >
          Antecipar para {formatDate(item.suggested)}
        </Button>
      )}
    </li>
  );
}
