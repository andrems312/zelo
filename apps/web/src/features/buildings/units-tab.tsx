import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Link2Off, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import {
  formatUnitCode,
  MAX_UNITS_PER_BUILDING,
  roleLabel,
  unitName,
  unitsByFloor,
  type BuildingUnit,
  type PropertySummary,
  type UnitInput,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { membersQuery } from '@/features/sharing/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { unitsQuery, useAddUnits, useDeleteUnit, useManagerHandover, useUnitCode, useUnlinkUnit } from './queries';

/**
 * As unidades do edifício. A gestão vê de cada uma só o nome e se está ligada: nada do imóvel
 * nem de quem mora (docs/EDIFICIOS.md).
 */
export function UnitsTab({ buildingId, canEdit }: { buildingId: string; canEdit: boolean }) {
  const units = useQuery(unitsQuery(buildingId));
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState<{ unit: BuildingUnit; code: string; expiresAt: string } | null>(null);
  const [removing, setRemoving] = useState<BuildingUnit | null>(null);
  const toast = useToast();
  const generate = useUnitCode(buildingId);
  const unlink = useUnlinkUnit(buildingId);
  const remove = useDeleteUnit(buildingId);

  if (units.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Carregando unidades" />
      </div>
    );
  }
  if (units.isError) return <Alert tone="error">{errorMessage(units.error)}</Alert>;
  const list = units.data;
  const linked = list.filter((u) => u.linked).length;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Unidades"
          description={
            list.length
              ? `${linked} de ${list.length} ${list.length === 1 ? 'unidade ligada' : 'unidades ligadas'} ao Zelo. Cada morador liga a própria unidade com um código de uso único e passa a ver o painel do edifício.`
              : 'Cadastre as unidades e entregue um código a cada morador. Quem liga a unidade passa a ver as manutenções, as garantias e os documentos que você liberar.'
          }
          action={
            canEdit && (
              <Button onClick={() => setAdding(true)}>
                <Plus className="size-4" aria-hidden /> Cadastrar unidades
              </Button>
            )
          }
        />
        <div className="px-5 py-4 sm:px-6">
          <p className="flex items-start gap-2 text-sm text-stone-600">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
            Privacidade: o edifício nunca vê dados da unidade (nome, dono, plano, gastos ou locação). Aqui aparece só se ela está ligada.
          </p>
        </div>
        {list.length > 0 && (
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {list.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 sm:px-6">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-stone-900">{unitName(u)}</span>
                  {u.floor && <span className="block text-[13px] text-stone-500">Andar {u.floor}</span>}
                </span>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs font-medium ring-1',
                    u.linked
                      ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
                      : u.codeActive
                        ? 'bg-sky-50 text-sky-800 ring-sky-200'
                        : 'bg-stone-100 text-stone-600 ring-stone-200',
                  )}
                >
                  {u.linked
                    ? `Ligada${u.linkedAt ? ` desde ${formatDate(u.linkedAt)}` : ''}`
                    : u.codeActive
                      ? `Código válido até ${formatDate(u.codeExpiresAt!)}`
                      : 'Não ligada'}
                </span>
                {canEdit && (
                  <span className="flex gap-1">
                    {u.linked ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={unlink.isPending && unlink.variables === u.id}
                        onClick={() =>
                          unlink.mutate(u.id, {
                            onSuccess: () => toast.success(`${unitName(u)} desligada: o morador deixa de ver o painel.`),
                            onError: (e) => toast.error(errorMessage(e)),
                          })
                        }
                      >
                        <Link2Off className="size-4" aria-hidden /> Desligar
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={generate.isPending && generate.variables === u.id}
                        onClick={() =>
                          generate.mutate(u.id, {
                            onSuccess: (r) => setCode({ unit: u, ...r }),
                            onError: (e) => toast.error(errorMessage(e)),
                          })
                        }
                      >
                        <KeyRound className="size-4" aria-hidden /> {u.codeActive ? 'Novo código' : 'Gerar código'}
                      </Button>
                    )}
                    <button
                      type="button"
                      onClick={() => setRemoving(u)}
                      aria-label={`Excluir ${unitName(u)}`}
                      title="Excluir unidade"
                      className="grid size-9 place-items-center rounded-md text-stone-400 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {adding && <AddUnitsDialog buildingId={buildingId} existing={list.length} onClose={() => setAdding(false)} />}

      <Dialog
        open={code !== null}
        onOpenChange={(o) => !o && setCode(null)}
        title={`Código de ${code ? unitName(code.unit) : ''}`}
        description="Entregue ao morador (impresso ou por mensagem). Ele digita o código na aba Edifício do imóvel dele. O código serve uma vez só e não aparece de novo aqui."
        footer={<Button onClick={() => setCode(null)}>Pronto</Button>}
      >
        {code && (
          <div className="space-y-3">
            <p className="rounded-lg bg-stone-50 py-4 text-center font-mono text-2xl font-semibold tracking-[0.2em] text-stone-900 ring-1 ring-stone-200">
              {formatUnitCode(code.code)}
            </p>
            <div className="flex items-center justify-between gap-3 text-sm text-stone-600">
              <span>Vale até {formatDate(code.expiresAt)}.</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await navigator.clipboard?.writeText(formatUnitCode(code.code));
                  toast.success('Código copiado.');
                }}
              >
                <Copy className="size-4" aria-hidden /> Copiar
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Excluir ${removing ? unitName(removing) : ''}?`}
        description={
          removing?.linked
            ? 'A unidade está ligada: o morador deixa de ver o painel do edifício. As solicitações que ele abriu continuam no edifício.'
            : 'A unidade sai da lista. Um código ainda não usado deixa de valer.'
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                removing &&
                remove.mutate(removing.id, {
                  onSuccess: () => {
                    toast.success('Unidade excluída.');
                    setRemoving(null);
                  },
                  onError: (e) => toast.error(errorMessage(e)),
                })
              }
            >
              Excluir unidade
            </Button>
          </>
        }
      />
    </div>
  );
}

function AddUnitsDialog({ buildingId, existing, onClose }: { buildingId: string; existing: number; onClose: () => void }) {
  const toast = useToast();
  const add = useAddUnits(buildingId);
  const [mode, setMode] = useState<'floors' | 'list'>('floors');
  const [floors, setFloors] = useState({ from: '1', to: '8', per: '4', prefix: 'Apto', block: '' });
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const units: UnitInput[] = useMemo(() => {
    const block = floors.block.trim() || null;
    if (mode === 'floors') {
      const from = Number(floors.from);
      const to = Number(floors.to);
      const per = Number(floors.per);
      if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(per) || from < 0 || to < from || per < 1 || per > 30 || to - from > 99) {
        return [];
      }
      return unitsByFloor(from, to, per, floors.prefix.trim()).map((u) => ({ ...u, block }));
    }
    return text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((label) => ({ label, block }));
  }, [mode, floors, text]);
  const tooMany = units.length > 200 || existing + units.length > MAX_UNITS_PER_BUILDING;

  async function submit() {
    setError(null);
    try {
      const r = await add.mutateAsync(units);
      toast.success(
        `${r.units.length} ${r.units.length === 1 ? 'unidade cadastrada' : 'unidades cadastradas'}${r.skipped ? `; ${r.skipped} já existiam` : ''}.`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const set = (k: keyof typeof floors) => (e: React.ChangeEvent<HTMLInputElement>) => setFloors((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title="Cadastrar unidades"
      description="Só o nome, o bloco e o andar. Unidades que já existem são ignoradas."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={add.isPending} disabled={!units.length || tooMany} onClick={submit}>
            Cadastrar {units.length || ''} {units.length === 1 ? 'unidade' : 'unidades'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex gap-2" role="radiogroup" aria-label="Como cadastrar">
          {(
            [
              ['floors', 'Por andar'],
              ['list', 'Uma por linha'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={mode === key}
              onClick={() => setMode(key)}
              className={cn(
                'rounded-full px-3 py-1 text-sm font-medium ring-1',
                mode === key ? 'bg-brand-50 text-brand-800 ring-brand-300' : 'bg-white text-stone-700 ring-stone-200 hover:bg-stone-50',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === 'floors' ? (
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Do andar" inputMode="numeric" value={floors.from} onChange={set('from')} />
            <Field label="Até o andar" inputMode="numeric" value={floors.to} onChange={set('to')} />
            <Field label="Por andar" inputMode="numeric" value={floors.per} onChange={set('per')} />
            <Field label="Prefixo" value={floors.prefix} onChange={set('prefix')} />
          </div>
        ) : (
          <TextareaField
            label="Unidades"
            rows={6}
            placeholder={'Apto 11\nApto 12\nLoja 1'}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        )}
        <Field label="Bloco ou torre (opcional)" placeholder="Ex.: Bloco A" className="sm:max-w-xs" value={floors.block} onChange={set('block')} />
        <p className="text-sm text-stone-600">
          {units.length
            ? `${units.length} ${units.length === 1 ? 'unidade' : 'unidades'}: ${units
                .slice(0, 4)
                .map((u) => u.label)
                .join(', ')}${units.length > 4 ? ` … ${units.at(-1)!.label}` : ''}`
            : 'Nenhuma unidade com esses dados.'}
        </p>
        {tooMany && <Alert tone="warning">Cadastre no máximo 200 por vez, até {MAX_UNITS_PER_BUILDING} no edifício.</Alert>}
      </div>
    </Dialog>
  );
}

/**
 * Troca de síndico: não é venda. A pessoa escolhida já tem acesso ao edifício; o histórico
 * inteiro continua com o condomínio, e quem passa a gestão fica como "gestão".
 */
export function ManagerHandoverCard({ property }: { property: PropertySummary }) {
  const members = useQuery(membersQuery(property.id));
  const handover = useManagerHandover(property.id);
  const toast = useToast();
  const [userId, setUserId] = useState('');
  const [confirm, setConfirm] = useState(false);
  const candidates = (members.data ?? []).filter((m) => m.role !== 'owner' && m.role !== 'tenant');
  const chosen = candidates.find((m) => m.userId === userId);

  return (
    <Card>
      <CardHeader
        title="Passar a gestão"
        description="Na troca de síndico, escolha quem assume entre as pessoas que já têm acesso ao edifício. O histórico, os documentos e os selos ficam com o condomínio; você continua como gestão e pode sair depois."
      />
      <div className="flex flex-wrap items-end gap-3 px-5 py-4 sm:px-6">
        {candidates.length === 0 ? (
          <p className="text-sm text-stone-600">Convide primeiro o novo síndico em “Pessoas”, com qualquer tipo de acesso.</p>
        ) : (
          <>
            <label className="min-w-0 flex-1 text-sm">
              <span className="mb-1.5 block font-medium text-stone-800">Novo síndico</span>
              <select
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                className="h-10 w-full rounded-md bg-white px-2 text-sm text-stone-800 ring-1 ring-stone-300 ring-inset focus:ring-2 focus:ring-brand-600 focus:outline-none"
              >
                <option value="">Escolha…</option>
                {candidates.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name} ({roleLabel(m.role, 'building').toLowerCase()})
                  </option>
                ))}
              </select>
            </label>
            <Button variant="secondary" disabled={!chosen} onClick={() => setConfirm(true)}>
              Passar a gestão
            </Button>
          </>
        )}
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Passar a gestão para ${chosen?.name ?? ''}?`}
        description="A pessoa vira síndica no Zelo: gere as pessoas, emite o dossiê e pode excluir o edifício. Você passa a gestão, sem gerir pessoas."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancelar
            </Button>
            <Button
              loading={handover.isPending}
              onClick={() =>
                handover.mutate(userId, {
                  onSuccess: () => {
                    toast.success(`${chosen?.name} agora é síndico do edifício.`);
                    setConfirm(false);
                  },
                  onError: (e) => toast.error(errorMessage(e)),
                })
              }
            >
              Confirmar troca
            </Button>
          </>
        }
      />
    </Card>
  );
}
