import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Ban, CheckCircle2, Clock, Download, FileText, Image, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { CATEGORIES, formatDossierCode, normalizeDossierCode, type PublicDossierFile } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Alert, Card, Logo } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { DossierContent, PlanSection, RequestsSection } from '@/features/sharing/public-content';
import { publicDossierFileUrl, publicDossierQuery } from '@/features/sharing/queries';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { formatBytes } from '@/lib/image';

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-stone-50">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-5 sm:px-8">
          <Link to="/" className="rounded-lg">
            <Logo />
          </Link>
          <span className="text-sm text-stone-500">Verificação de dossiê</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10 sm:px-8">{children}</main>
    </div>
  );
}

function CodeForm({ initial = '' }: { initial?: string }) {
  const navigate = useNavigate();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  return (
    <form
      noValidate
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      onSubmit={async (e) => {
        e.preventDefault();
        const code = normalizeDossierCode(value);
        if (!code) return setError('O código tem 12 letras e números, como ABCD-2345-EFGH.');
        await navigate({ to: '/verificar/$code', params: { code: formatDossierCode(code) } });
      }}
    >
      <Field
        label="Código de verificação"
        className="flex-1"
        placeholder="ABCD-2345-EFGH"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        value={value}
        error={error}
        onChange={(e) => {
          setValue(e.target.value);
          setError(undefined);
        }}
      />
      <Button type="submit" size="lg">
        <Search className="size-4" aria-hidden /> Verificar
      </Button>
    </form>
  );
}

/** Sem código: explica e pede o código impresso no dossiê. */
export function VerifyDossierFormPage() {
  return (
    <Shell>
      <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">Conferir um dossiê do Zelo</h1>
      <p className="mt-2 leading-relaxed text-stone-600">
        Recebeu o dossiê de manutenção de um imóvel? Digite o código impresso na capa para conferir se o histórico é
        autêntico e não foi alterado depois da emissão.
      </p>
      <Card className="mt-8 p-5 sm:p-6">
        <CodeForm />
      </Card>
    </Shell>
  );
}

const FILE_GROUPS: { group: PublicDossierFile['group']; title: string }[] = [
  { group: 'document', title: 'Documentos' },
  { group: 'equipment', title: 'Notas e manuais dos equipamentos' },
  { group: 'photo', title: 'Fotos dos serviços' },
];

/** Os arquivos que o proprietário liberou, como estavam na emissão. */
function FilesCard({ code, files }: { code: string; files: PublicDossierFile[] }) {
  return (
    <Card className="mt-6">
      <div className="border-b border-stone-100 px-5 py-4 sm:px-6">
        <h2 className="font-semibold text-stone-900">Arquivos liberados pelo proprietário</h2>
        <p className="mt-0.5 text-sm text-stone-500">
          Os mesmos arquivos guardados na emissão: o Zelo só abre os que continuam com a mesma impressão digital.
        </p>
      </div>
      {FILE_GROUPS.map(({ group, title }) => {
        const items = files.filter((f) => f.group === group);
        if (!items.length) return null;
        return (
          <section key={group} aria-label={title} className="border-b border-stone-100 last:border-0">
            <h3 className="px-5 pt-3 text-xs font-semibold tracking-wide text-stone-500 uppercase sm:px-6">{title}</h3>
            <ul className="divide-y divide-stone-100">
              {items.map((f) => {
                const Icon = f.mimeType.startsWith('image/') ? Image : FileText;
                return (
                  <li key={f.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
                    <Icon className="size-5 shrink-0 text-stone-400" aria-hidden />
                    <span className="min-w-0 flex-1">
                      {f.available ? (
                        <a
                          href={publicDossierFileUrl(code, f.id)}
                          target="_blank"
                          rel="noreferrer"
                          className="block truncate font-medium text-brand-800 underline-offset-2 hover:underline"
                        >
                          {f.name}
                        </a>
                      ) : (
                        <span className="block truncate font-medium text-stone-500 line-through">{f.name}</span>
                      )}
                      <span className="block text-[13px] text-stone-500">
                        {f.context} · {formatBytes(f.sizeBytes)}
                        {!f.available && ' · removido ou alterado depois da emissão'}
                      </span>
                    </span>
                    {f.available && (
                      <a
                        href={publicDossierFileUrl(code, f.id, true)}
                        download
                        className="rounded-lg p-2 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
                        aria-label={`Baixar ${f.name}`}
                      >
                        <Download className="size-4" aria-hidden />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </Card>
  );
}

export function VerifyDossierPage() {
  const { code } = useParams({ from: '/verificar/$code' });
  const query = useQuery(publicDossierQuery(code));

  if (query.isPending) {
    return (
      <Shell>
        <div className="flex justify-center py-20 text-brand-700">
          <Spinner className="size-8" label="Conferindo o dossiê" />
        </div>
      </Shell>
    );
  }

  if (query.isError) {
    return (
      <Shell>
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">Dossiê não encontrado</h1>
        <Alert tone="error" className="mt-6">
          {errorMessage(query.error)}
        </Alert>
        <Card className="mt-6 p-5 sm:p-6">
          <CodeForm initial={code} />
        </Card>
      </Shell>
    );
  }

  const d = query.data;
  if (d.status === 'revoked') {
    return (
      <Shell>
        <div className="flex items-start gap-4">
          <Ban className="mt-1 size-9 shrink-0 text-red-600" aria-hidden />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-stone-900">Este dossiê foi revogado</h1>
            <p className="mt-2 leading-relaxed text-stone-600">
              O dossiê <span className="font-mono font-semibold">{formatDossierCode(d.code)}</span>, emitido em{' '}
              {formatDate(d.createdAt)}, foi revogado pelo proprietário em {formatDate(d.revokedAt)}. Não use este documento
              como referência; peça um dossiê atualizado.
            </p>
          </div>
        </div>
      </Shell>
    );
  }

  if (d.status === 'expired') {
    return (
      <Shell>
        <div className="flex items-start gap-4">
          <Clock className="mt-1 size-9 shrink-0 text-amber-600" aria-hidden />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-stone-900">O prazo deste dossiê terminou</h1>
            <p className="mt-2 leading-relaxed text-stone-600">
              O dossiê <span className="font-mono font-semibold">{formatDossierCode(d.code)}</span>, emitido em{' '}
              {formatDate(d.createdAt)}, podia ser conferido até {formatDate(d.expiredAt)}. Peça ao proprietário que
              prorrogue o prazo ou envie um dossiê atualizado.
            </p>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div
        className={
          d.intact
            ? 'rounded-2xl bg-brand-50 p-5 ring-1 ring-brand-200 sm:p-6'
            : 'rounded-2xl bg-red-50 p-5 ring-1 ring-red-200 sm:p-6'
        }
      >
        <div className="flex items-start gap-4">
          {d.intact ? (
            <ShieldCheck className="size-10 shrink-0 text-brand-700" aria-hidden />
          ) : (
            <ShieldAlert className="size-10 shrink-0 text-red-600" aria-hidden />
          )}
          <div>
            <h1 className="text-xl font-bold tracking-tight text-stone-900 sm:text-2xl">
              {d.intact ? 'Histórico autêntico e sem alterações' : 'Atenção: o histórico não confere'}
            </h1>
            <p className="mt-1.5 leading-relaxed text-stone-700">
              {d.intact
                ? `Os ${d.recordsCount} serviços deste dossiê continuam exatamente como estavam quando ele foi emitido.`
                : 'Algum registro deste dossiê não bate mais com o selo da emissão. Não confie neste documento sem conversar com o proprietário.'}
            </p>
          </div>
        </div>
      </div>

      <dl className="mt-6 grid gap-4 sm:grid-cols-4">
        <div>
          <dt className="text-[13px] text-stone-500">Imóvel</dt>
          <dd className="font-semibold text-stone-900">{d.property.name ?? 'Não informado nesta emissão'}</dd>
          {(d.property.city || d.property.state) && (
            <dd className="text-sm text-stone-600">{[d.property.city, d.property.state].filter(Boolean).join(' / ')}</dd>
          )}
        </div>
        <div>
          <dt className="text-[13px] text-stone-500">Emitido em</dt>
          <dd className="font-semibold text-stone-900">{formatDate(d.createdAt)}</dd>
        </div>
        <div>
          <dt className="text-[13px] text-stone-500">Código</dt>
          <dd className="font-mono font-semibold text-stone-900">{formatDossierCode(d.code)}</dd>
        </div>
        <div>
          <dt className="text-[13px] text-stone-500">Pode ser conferido</dt>
          <dd className="font-semibold text-stone-900">{d.expiresAt ? `até ${formatDate(d.expiresAt)}` : 'sem prazo'}</dd>
        </div>
      </dl>

      {d.ownerChangedAt && (
        <Alert tone="info" title="O imóvel mudou de proprietário depois desta emissão" className="mt-6">
          As mudanças mostradas abaixo vão até {formatDate(d.ownerChangedAt)}, data da transferência. O que o novo
          proprietário fez depois não aparece por este link, e itens que ele alterou aparecem como estavam na emissão.
          Para ver o histórico atual, peça a ele um dossiê novo.
        </Alert>
      )}

      {d.newerRecords > 0 && (
        <Alert tone="info" className="mt-6">
          Depois da emissão{d.ownerChangedAt ? ' e até a transferência' : ''}, {d.newerRecords}{' '}
          {d.newerRecords === 1 ? 'novo serviço foi registrado' : 'novos serviços foram registrados'}.
          {d.ownerChangedAt ? '' : ' O histórico continua crescendo; peça um dossiê atualizado para ver tudo.'}
        </Alert>
      )}

      {d.content && <DossierContent content={d.content} />}

      <Card className="mt-6">
        <div className="border-b border-stone-100 px-5 py-4 sm:px-6">
          <h2 className="font-semibold text-stone-900">Serviços no dossiê</h2>
          <p className="mt-0.5 text-sm text-stone-500">
            Compare com o PDF: o número e o começo do selo de cada serviço devem ser iguais.
          </p>
        </div>
        {d.records.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-500 sm:px-6">O dossiê foi emitido antes do primeiro serviço selado.</p>
        ) : (
          <ol className="divide-y divide-stone-100">
            {d.records.map((r) => (
              <li key={r.seq} className="flex gap-3 px-5 py-3 sm:px-6">
                <span className="w-8 shrink-0 pt-0.5 text-sm font-semibold text-brand-700 tabular-nums">#{r.seq}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900">
                    {r.title}
                    {r.voided && (
                      <span className="ml-2 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600">
                        anulado
                      </span>
                    )}
                  </span>
                  <span className="block text-sm text-stone-500">
                    {formatDate(`${r.performedOn}T12:00:00`)} · {CATEGORIES[r.category]}
                    {r.providerName && ` · ${r.providerName}`}
                  </span>
                </span>
                <span className="hidden shrink-0 pt-0.5 font-mono text-xs text-stone-500 sm:block">
                  {r.hash.slice(0, 8)}…{r.hash.slice(-6)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {d.content?.requests && (
        <RequestsSection requests={d.content.requests} openIncluded={d.content.openRequestsIncluded} />
      )}
      {d.content?.plan && <PlanSection plan={d.content.plan} />}

      {d.files.length > 0 && <FilesCard code={d.code} files={d.files} />}

      <section className="mt-8 text-sm leading-relaxed text-stone-600">
        <h2 className="flex items-center gap-2 font-semibold text-stone-900">
          <CheckCircle2 className="size-4 text-brand-700" aria-hidden /> Como funciona
        </h2>
        <p className="mt-2">
          Cada serviço registrado no Zelo é selado cerca de 48 horas depois: calculamos uma impressão digital (SHA-256) do
          conteúdo, das fotos e notas anexadas e do selo do serviço anterior. Se qualquer coisa mudar, os selos deixam de
          conferir. Nota ou recibo juntado depois do selo aparece marcado como complementar e não entra nessa conta. O selo comprova que o registro não foi alterado; para confirmar a execução do serviço, peça as notas
          fiscais e o contato dos prestadores.
        </p>
        <p className="mt-2">
          Documentos, equipamentos, solicitações, plano de manutenção e proprietários não têm selo próprio: na emissão, o Zelo guardou uma fotografia deles,
          com a impressão digital de cada arquivo. Esta página compara essa fotografia com o imóvel de hoje e aponta o que
          mudou, sem mostrar os valores novos. Valores de serviços e orçamentos nunca aparecem aqui.
        </p>
      </section>
    </Shell>
  );
}
