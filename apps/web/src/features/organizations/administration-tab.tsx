import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Briefcase, History, ShieldCheck } from 'lucide-react';
import { END_REASONS, MANAGEMENT_ACCESS, ORG_ROLES, type BuildingManagement, type ManagementAccess } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { administrationQuery, useConnectOrganization, useEndManagement, useLookupOrganization, useUpdateManagement } from './queries';

/**
 * A administradora do edifício, do lado do condomínio: quem é, com que nível, quem da equipe
 * tem acesso e o histórico das anteriores. Só o síndico liga, muda e encerra.
 */
export function AdministrationTab({ buildingId, canManage }: { buildingId: string; canManage: boolean }) {
  const admin = useQuery(administrationQuery(buildingId));
  const [ending, setEnding] = useState(false);
  const update = useUpdateManagement(buildingId);
  const toast = useToast();
  if (admin.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Carregando" />
      </div>
    );
  }
  if (admin.isError) return <Alert tone="error">{errorMessage(admin.error)}</Alert>;
  const { current, history } = admin.data;

  return (
    <div className="space-y-6">
      {current ? (
        <Card>
          <CardHeader
            title={current.organization.name}
            description={`Administradora desde ${formatDate(current.startedAt)}${current.grantedByName ? `, liberada por ${current.grantedByName}` : ''}.${current.fromDraft ? ` Veio de um pré-cadastro feito pela administradora em ${formatDate(current.fromDraft.createdAt)}; os dados foram conferidos no aceite${current.fromDraft.linkedExisting ? ', usando o edifício que já existia no Zelo' : ''}.` : ''}`}
          />
          <div className="space-y-4 px-5 pb-5">
            {canManage ? (
              <SelectField
                label="Nível de acesso da equipe"
                value={current.access}
                disabled={update.isPending}
                onChange={async (e) => {
                  try {
                    await update.mutateAsync({ id: current.id, access: e.target.value as ManagementAccess });
                    toast.success('Nível atualizado.');
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                {(Object.keys(MANAGEMENT_ACCESS) as ManagementAccess[]).map((a) => (
                  <option key={a} value={a}>
                    {MANAGEMENT_ACCESS[a]}
                  </option>
                ))}
              </SelectField>
            ) : (
              <p className="text-sm text-stone-700">{MANAGEMENT_ACCESS[current.access]}.</p>
            )}
            <div>
              <h3 className="text-sm font-semibold text-stone-900">Quem da administradora tem acesso</h3>
              {current.team.length === 0 ? (
                <p className="text-sm text-stone-500">Ninguém agora.</p>
              ) : (
                <ul className="mt-1 space-y-0.5 text-sm text-stone-700">
                  {current.team.map((m) => (
                    <li key={m.userId}>
                      {m.name} · {ORG_ROLES[m.role]} · {m.buildingRole === 'editor' ? 'gestão' : 'consulta'}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-[13px] text-stone-500">A própria administradora escolhe quem da equipe cuida do edifício, dentro do nível que você definiu.</p>
            </div>
            <Alert tone="info">
              A equipe vê o edifício e as áreas comuns. As unidades e os dados dos moradores continuam privados: nada delas é liberado à administradora.
            </Alert>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="danger-outline" onClick={() => setEnding(true)}>
                  Encerrar a administradora
                </Button>
              </div>
            )}
          </div>
        </Card>
      ) : canManage ? (
        <ConnectCard buildingId={buildingId} />
      ) : (
        <Card className="p-5 text-sm text-stone-600">O edifício não tem administradora no Zelo. Só o síndico pode ligar uma.</Card>
      )}
      {current && canManage && <ConnectCard buildingId={buildingId} replacing={current.organization.name} />}

      {history.length > 0 && (
        <Card>
          <CardHeader title="Administradoras anteriores" description="O que cada uma registrou continua no edifício." />
          <ul className="divide-y divide-stone-100">
            {history.map((h: BuildingManagement) => (
              <li key={h.id} className="flex items-start gap-3 px-5 py-3 text-sm">
                <History className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
                <div>
                  <p className="font-medium text-stone-800">{h.organization.name}</p>
                  <p className="text-[13px] text-stone-500">
                    {formatDate(h.startedAt)} a {formatDate(h.endedAt!)} · {h.endReason ? END_REASONS[h.endReason] : 'Encerrada'}
                    {h.endedByName && ` · ${h.endedByName}`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {ending && current && <EndDialog buildingId={buildingId} management={current} onClose={() => setEnding(false)} />}
    </div>
  );
}

function ConnectCard({ buildingId, replacing }: { buildingId: string; replacing?: string }) {
  const lookup = useLookupOrganization(buildingId);
  const connect = useConnectOrganization(buildingId);
  const toast = useToast();
  const [code, setCode] = useState('');
  const [access, setAccess] = useState<ManagementAccess>('editor');
  const [open, setOpen] = useState(!replacing);

  async function onLookup(e: FormEvent) {
    e.preventDefault();
    await lookup.mutateAsync(code).catch(() => undefined);
  }
  if (!open) {
    return (
      <div>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          <Briefcase className="size-4" aria-hidden /> Trocar de administradora
        </Button>
      </div>
    );
  }
  const found = lookup.data;
  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-1.5 text-base font-semibold text-stone-900">
        <ShieldCheck className="size-4 text-brand-700" aria-hidden /> {replacing ? 'Trocar de administradora' : 'Ligar a administradora do condomínio'}
      </h2>
      <p className="mt-1 text-sm text-stone-600">
        Peça à administradora o código dela no Zelo. A equipe passa a acompanhar o edifício, sem acesso às unidades.
        {replacing && ` O acesso de "${replacing}" termina na hora, e o histórico fica com o edifício.`}
      </p>
      {!found ? (
        <form onSubmit={onLookup} className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Código da administradora" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" required className="font-mono" />
          <Button type="submit" variant="secondary" loading={lookup.isPending}>
            Conferir
          </Button>
        </form>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="rounded-lg bg-stone-50 p-3 text-sm ring-1 ring-stone-200 ring-inset">
            <p className="font-semibold text-stone-900">{found.name}</p>
            <p className="text-[13px] text-stone-500">
              {found.taxId ? `CNPJ ${found.taxId.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')} · ` : ''}
              {found.buildings === 1 ? '1 edifício no Zelo' : `${found.buildings} edifícios no Zelo`}
            </p>
          </div>
          <SelectField label="Nível de acesso" value={access} onChange={(e) => setAccess(e.target.value as ManagementAccess)}>
            {(Object.keys(MANAGEMENT_ACCESS) as ManagementAccess[]).map((a) => (
              <option key={a} value={a}>
                {MANAGEMENT_ACCESS[a]}
              </option>
            ))}
          </SelectField>
          <div className="flex gap-2">
            <Button
              loading={connect.isPending}
              onClick={async () => {
                try {
                  await connect.mutateAsync({ code, access });
                  toast.success(`${found.name} agora acompanha o edifício.`);
                  lookup.reset();
                  setCode('');
                  if (replacing) setOpen(false);
                } catch (e) {
                  toast.error(errorMessage(e));
                }
              }}
            >
              Confirmar
            </Button>
            <Button variant="ghost" onClick={() => lookup.reset()}>
              Voltar
            </Button>
          </div>
        </div>
      )}
      {lookup.isError && <Alert tone="error" className="mt-3">{errorMessage(lookup.error)}</Alert>}
    </Card>
  );
}

function EndDialog({ buildingId, management, onClose }: { buildingId: string; management: BuildingManagement; onClose: () => void }) {
  const end = useEndManagement(buildingId);
  const toast = useToast();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Encerrar ${management.organization.name}?`}
      description="A equipe da administradora perde o acesso ao edifício agora. Tudo o que foi registrado continua no edifício, e o vínculo fica no histórico."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            loading={end.isPending}
            onClick={async () => {
              try {
                await end.mutateAsync(management.id);
                toast.success('Administradora encerrada.');
                onClose();
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            Encerrar
          </Button>
        </>
      }
    />
  );
}
