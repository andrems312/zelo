import { Fragment, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Camera, ChevronRight, FileCode2, FileSpreadsheet, Sparkles, Upload } from 'lucide-react';
import { IMPORT_SOURCES, IMPORT_STATUSES, MAX_IMPORT_ROWS, can, type MemberRole } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { aiStatusQuery, importsQuery, useSetAiConsent, useStartImport } from '@/features/imports/queries';
import { propertyQuery } from '@/features/properties/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageTitle } from '@/lib/page-title';

export type ImportKind = 'gastos' | 'servicos' | 'nota' | 'ia';

const KINDS: Record<
  ImportKind,
  { title: string; description: string; icon: typeof Upload; accept: string; source: 'csv' | 'nfe' | 'ai'; target?: 'expense' | 'record' }
> = {
  gastos: {
    title: 'Planilha de gastos',
    description: 'Contas e despesas que você já anota numa planilha. No Excel ou no Google Planilhas, salve como CSV.',
    icon: FileSpreadsheet,
    accept: '.csv,text/csv,text/plain',
    source: 'csv',
    target: 'expense',
  },
  servicos: {
    title: 'Planilha de serviços',
    description: 'Consertos, manutenções e reformas já feitos, para montar o Histórico de uma vez.',
    icon: FileSpreadsheet,
    accept: '.csv,text/csv,text/plain',
    source: 'csv',
    target: 'record',
  },
  nota: {
    title: 'Nota fiscal (XML)',
    description:
      'O XML da NF-e, que a loja manda por e-mail, ou da NFS-e do prestador. A compra vira gasto (e o aparelho, equipamento); o serviço vai para o Histórico.',
    icon: FileCode2,
    accept: '.xml,text/xml,application/xml',
    source: 'nfe',
  },
  ia: {
    title: 'Foto ou PDF de recibo',
    description: 'A IA lê o recibo e sugere o que cadastrar. Você confere tudo antes de entrar.',
    icon: Camera,
    accept: 'image/jpeg,image/png,image/webp,application/pdf',
    source: 'ai',
  },
};

function allowedKinds(role: MemberRole, aiEnabled: boolean): ImportKind[] {
  const kinds: ImportKind[] = [];
  if (can(role, 'finance.edit')) kinds.push('gastos');
  if (can(role, 'records.edit')) kinds.push('servicos');
  if (can(role, 'finance.edit') || can(role, 'records.edit') || can(role, 'equipment.edit')) kinds.push('nota');
  if (aiEnabled && kinds.length) kinds.push('ia');
  return kinds;
}

/** Escolher o que importar e enviar o arquivo. A revisão vem depois, na tela do lote. */
export function ImportNewPage() {
  const { propertyId } = useParams({ from: '/app/imoveis/$propertyId/importar' });
  const search = useSearch({ from: '/app/imoveis/$propertyId/importar' });
  const property = useQuery(propertyQuery(propertyId));
  const ai = useQuery(aiStatusQuery());
  const recent = useQuery(importsQuery(propertyId));
  const navigate = useNavigate();
  const start = useStartImport(propertyId);
  const consent = useSetAiConsent();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<ImportKind | null>(search.tipo ?? null);
  const [progress, setProgress] = useState<number | null>(null);
  usePageTitle('Importar');

  if (property.isPending || ai.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando" />
      </div>
    );
  }
  if (property.isError) return <Alert tone="error">{errorMessage(property.error)}</Alert>;

  const kinds = allowedKinds(property.data.role, Boolean(ai.data?.enabled));
  const kind = picked && kinds.includes(picked) ? picked : null;
  const k = kind ? KINDS[kind] : null;
  const aiBlocked = kind === 'ia' && ai.data && (!ai.data.consented || ai.data.usedThisMonth >= ai.data.monthlyLimit);
  const backTab = kind === 'gastos' ? 'gastos' : 'historico';

  const send = (file: File) => {
    if (!k) return;
    setProgress(0);
    start.mutate(
      { source: k.source, target: k.target, file, onProgress: setProgress },
      {
        onSuccess: (batch) => void navigate({ to: '/app/importacoes/$importId', params: { importId: batch.id } }),
        onSettled: () => {
          setProgress(null);
          if (input.current) input.current.value = '';
        },
      },
    );
  };

  const panel = k && (
            <Card className="space-y-4 p-5 sm:col-span-2 sm:p-6">
              {kind === 'ia' && ai.data && (
                <div className="space-y-3">
                  {ai.data.simulated && (
                    <Alert tone="info" title="Leitura simulada">
                      Ainda não há um serviço de IA ligado. O simulador cria uma sugestão a partir do nome do arquivo, para testar a
                      revisão. Ex.: “recibo-troca-do-chuveiro-389,90.jpg”.
                    </Alert>
                  )}
                  <Checkbox
                    label={
                      <>
                        Autorizo enviar os documentos que eu escolher para leitura automática.{' '}
                        <span className="text-stone-500">
                          O arquivo vai para o serviço de leitura e não fica guardado no Zelo. Nome, CPF e endereço de quem comprou não
                          são cadastrados.
                        </span>
                      </>
                    }
                    checked={ai.data.consented}
                    disabled={consent.isPending}
                    onChange={(e) => consent.mutate(e.target.checked)}
                  />
                  <p className="text-sm text-stone-500">
                    {ai.data.usedThisMonth} de {ai.data.monthlyLimit} leituras usadas neste mês.
                  </p>
                  {ai.data.usedThisMonth >= ai.data.monthlyLimit && (
                    <Alert tone="warning">Você já usou todas as leituras deste mês. Importe a planilha ou o XML, ou cadastre à mão.</Alert>
                  )}
                </div>
              )}
              {k.source === 'csv' && (
                <ul className="list-disc space-y-1 pl-5 text-sm text-stone-600">
                  <li>Uma linha por gasto ou serviço, com data, descrição e valor. A primeira linha pode ter os nomes das colunas.</li>
                  <li>Aceita a planilha exportada pelo próprio Zelo (Gastos → Exportar).</li>
                  <li>Até {MAX_IMPORT_ROWS} linhas por arquivo.</li>
                </ul>
              )}
              {start.isError && <Alert tone="error">{errorMessage(start.error)}</Alert>}
              <input
                ref={input}
                type="file"
                accept={k.accept}
                className="sr-only"
                aria-label={`Escolher arquivo: ${k.title}`}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) send(f);
                }}
              />
              <Button size="lg" block disabled={Boolean(aiBlocked) || start.isPending} loading={start.isPending} onClick={() => input.current?.click()}>
                {kind === 'ia' ? <Sparkles className="size-5" aria-hidden /> : <Upload className="size-5" aria-hidden />}
                {start.isPending
                  ? progress !== null && progress < 1
                    ? `Enviando… ${Math.round(progress * 100)}%`
                    : 'Lendo o arquivo…'
                  : 'Escolher arquivo'}
              </Button>
            </Card>
  );

  return (
    <>
      <Link
        to="/app/imoveis/$propertyId"
        params={{ propertyId }}
        search={{ aba: backTab }}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> {property.data.name}
      </Link>
      <header className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">Importar</h1>
        <p className="mt-1 text-sm text-stone-600">
          Traga o que você já tem anotado. Nada entra no imóvel antes de você conferir linha por linha.
        </p>
      </header>

      {kinds.length === 0 ? (
        <Alert tone="info">Seu acesso a este imóvel não permite importar.</Alert>
      ) : (
        <div className="space-y-6">
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-stone-800">O que você quer importar?</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {kinds.map((id) => {
                const item = KINDS[id];
                const Icon = item.icon;
                const active = kind === id;
                return (
                  <Fragment key={id}>
                  <label
                    className={cn(
                      'flex cursor-pointer gap-3 rounded-xl bg-white p-4 shadow-card ring-1 transition-shadow',
                      active ? 'ring-2 ring-brand-600' : 'ring-stone-200 hover:ring-stone-300',
                    )}
                  >
                    <input
                      type="radio"
                      name="import-kind"
                      value={id}
                      checked={active}
                      onChange={() => setPicked(id)}
                      className="sr-only"
                    />
                    <span className={cn('grid size-10 shrink-0 place-items-center rounded-lg', active ? 'bg-brand-50 text-brand-800' : 'bg-stone-100 text-stone-600')}>
                      <Icon className="size-5" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-semibold text-stone-900">
                        {item.title}
                        {id === 'ia' && ai.data?.simulated && (
                          <span className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800 ring-1 ring-violet-200">
                            Simulador
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-sm text-stone-600">{item.description}</span>
                    </span>
                  </label>
                  {active && panel}
                  </Fragment>
                );
              })}
            </div>
          </fieldset>


          {recent.data && recent.data.length > 0 && (
            <section>
              <h2 className="mb-2 text-sm font-semibold text-stone-800">Suas importações neste imóvel</h2>
              <Card className="divide-y divide-stone-100">
                {recent.data.map((b) => (
                  <Link
                    key={b.id}
                    to="/app/importacoes/$importId"
                    params={{ importId: b.id }}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-stone-50"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-stone-900">{b.filename}</span>
                      <span className="block text-sm text-stone-500">
                        {IMPORT_SOURCES[b.source]} · {IMPORT_STATUSES[b.status]}
                        {b.status === 'done' ? ` · ${b.counts.created} ${b.counts.created === 1 ? 'item' : 'itens'}` : ''}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-stone-400" aria-hidden />
                  </Link>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}
    </>
  );
}
