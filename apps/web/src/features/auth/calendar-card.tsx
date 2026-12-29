import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Copy } from 'lucide-react';
import { CALENDAR_FEED_MONTHS, type CalendarFeed } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';

const calendarQuery = {
  queryKey: ['account', 'calendar'] as const,
  queryFn: () => api<{ calendar: CalendarFeed }>('GET', '/account/calendar').then((r) => r.calendar),
};

/**
 * Agenda no calendário do celular: um link privado que o Google Agenda, o Apple e o
 * Outlook assinam. A URL só aparece ao ser criada (guardamos só o hash dela).
 */
export function CalendarCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const feed = useQuery(calendarQuery);
  const [url, setUrl] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ calendar: CalendarFeed }>('POST', '/account/calendar').then((r) => r.calendar),
    onSuccess: (c) => {
      setUrl(c.url ?? null);
      qc.setQueryData(calendarQuery.queryKey, { ...c, url: undefined });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api('DELETE', '/account/calendar'),
    onSuccess: () => {
      setUrl(null);
      qc.setQueryData(calendarQuery.queryKey, { enabled: false, createdAt: null });
      toast.success('Link da agenda desligado. Remova a agenda “Zelo” do seu calendário.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const enabled = feed.data?.enabled ?? false;

  return (
    <Card>
      <CardHeader
        title="Agenda no seu calendário"
        description={`As manutenções dos próximos ${CALENDAR_FEED_MONTHS} meses e as visitas marcadas aparecem no Google Agenda, no Apple Calendário ou no Outlook, e se atualizam sozinhas.`}
      />
      <div className="space-y-4 p-5 sm:p-6">
        {url ? (
          <div className="space-y-3">
            <p className="text-sm font-medium text-stone-900">Copie o link agora: por segurança, ele não aparece de novo.</p>
            <div className="flex flex-wrap gap-2">
              <input
                readOnly
                aria-label="Link da agenda"
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-stone-50 px-3 py-2 font-mono text-xs text-stone-700"
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  navigator.clipboard.writeText(url).then(
                    () => toast.success('Link copiado.'),
                    () => toast.error('Não deu para copiar. Selecione o link e copie à mão.'),
                  )
                }
              >
                <Copy className="size-4" aria-hidden /> Copiar
              </Button>
              <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={url.replace(/^https?:/, 'webcal:')}>
                <CalendarPlus className="size-4" aria-hidden /> Abrir no calendário
              </a>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-sm text-stone-600">
              <li>Google Agenda (no computador): Outras agendas, “+”, “Do URL” e cole o link.</li>
              <li>iPhone: toque em “Abrir no calendário”, ou Ajustes, Calendário, Contas, Adicionar Conta, Outra, Calendário Assinado.</li>
              <li>Outlook: Adicionar calendário, “Assinar da Web”.</li>
            </ul>
          </div>
        ) : (
          <p className="text-sm text-stone-600">
            {enabled
              ? `Ligada${feed.data?.createdAt ? `, link criado ${formatRelative(feed.data.createdAt)}` : ''}. Perdeu o link ou desconfia que alguém o tem? Gere outro: o anterior para de funcionar.`
              : 'O link leva só o nome do imóvel e da tarefa (sem endereço, valores ou documentos). Quem tiver o link vê esses itens; trate como uma senha.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => create.mutate()} disabled={create.isPending || feed.isPending}>
            {enabled ? 'Gerar novo link' : 'Gerar link da agenda'}
          </Button>
          {enabled && (
            <Button size="sm" variant="ghost" onClick={() => remove.mutate()} disabled={remove.isPending}>
              Desligar
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
