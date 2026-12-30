import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, CheckCircle2, Info, Lock, Scale, UserPlus, XCircle } from 'lucide-react';
import {
  BR_STATES,
  DECLINE_REASONS,
  MANAGEMENT_ACCESS,
  type BuildingDraftData,
  type BuildingInvitePreview,
  type DeclineReason,
  type ManagementAccess,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { meQuery, useLogout } from '@/features/auth/queries';
import { addressLine } from '@/features/organizations/drafts-panel';
import { buildingInvitePreviewQuery, useAcceptBuildingDraft, useDeclineBuildingDraft } from '@/features/organizations/queries';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatRelative } from '@/lib/format';
import { AuthLayout } from '@/routes/auth/auth-layout';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const cnpj = (v: string) => v.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

function Box({ icon: Icon, children, tone = 'stone' }: { icon: typeof Info; children: ReactNode; tone?: 'stone' | 'amber' }) {
  return (
    <div
      className={cn(
        'flex gap-3 rounded-lg p-4 text-sm ring-1 ring-inset',
        tone === 'amber' ? 'bg-amber-50 text-amber-950 ring-amber-200' : 'bg-stone-50 text-stone-700 ring-stone-200',
      )}
    >
      <Icon className={cn('size-5 shrink-0', tone === 'amber' ? 'text-amber-700' : 'text-brand-700')} aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Aberta pelo link que a administradora mandou ao síndico, para conferir e assumir o edifício. */
export function BuildingInvitePage() {
  const { token } = useSearch({ from: '/convite-edificio' });
  const me = useQuery(meQuery);
  const preview = useQuery({ ...buildingInvitePreviewQuery(token ?? '', me.data?.id ?? null), enabled: Boolean(token) && !me.isPending });
  const [declined, setDeclined] = useState(false);

  if (declined) {
    return (
      <AuthLayout title="Convite recusado">
        <Box icon={CheckCircle2}>
          <p>Avisamos a administradora. Nenhum edifício foi criado e o seu nome e e-mail foram apagados do pré-cadastro.</p>
        </Box>
        <Link to={me.data ? '/app' : '/'} className={buttonClass({ block: true, size: 'lg', className: 'mt-6' })}>
          {me.data ? 'Ir para o Zelo' : 'Conhecer o Zelo'}
        </Link>
      </AuthLayout>
    );
  }
  if (!token || preview.isError) {
    return (
      <AuthLayout title="Convite indisponível">
        <div className="flex gap-3 rounded-lg bg-red-50 p-4 text-sm text-red-900 ring-1 ring-red-200 ring-inset">
          <XCircle className="size-5 shrink-0" aria-hidden />
          <p>{preview.isError ? errorMessage(preview.error) : 'O link está incompleto.'} Se ainda precisar, peça um novo convite à administradora.</p>
        </div>
        <Link to={me.data ? '/app' : '/'} className={buttonClass({ block: true, size: 'lg', className: 'mt-6' })}>
          {me.data ? 'Ir para o Zelo' : 'Conhecer o Zelo'}
        </Link>
      </AuthLayout>
    );
  }
  if (preview.isPending || me.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-brand-700">
        <Spinner className="size-8" label="Carregando convite" />
      </div>
    );
  }
  const invite = preview.data;
  const here = `/convite-edificio?token=${encodeURIComponent(token)}`;
  const user = me.data;
  const sameEmail = user?.email === invite.email;

  return (
    <AuthLayout title={`Confirme o cadastro de ${invite.data.name}`}>
      <div className="space-y-4">
        <Box icon={Building2}>
          <p>
            <strong>{invite.organizationName}</strong>
            {invite.organizationTaxId && <span className="text-stone-500"> (CNPJ {cnpj(invite.organizationTaxId)})</span>} pré-cadastrou este
            edifício e pede acesso de <strong>{invite.proposedAccess === 'editor' ? 'gestão' : 'consulta'}</strong>
            {invite.invitedByName && <> (convite de {invite.invitedByName})</>}.
          </p>
          {invite.message && <p className="mt-2 border-l-2 border-stone-300 pl-3 text-stone-600">“{invite.message}”</p>}
          <p className="mt-1 text-[13px] text-stone-500">O convite vence {formatRelative(invite.expiresAt)}.</p>
        </Box>
        <Box icon={Info} tone="amber">
          <p className="font-medium">Dados informados pela administradora, ainda não conferidos:</p>
          <p className="mt-1">
            {invite.data.name}
            {addressLine(invite.data) && ` · ${addressLine(invite.data)}`}
            {invite.data.builtYear && ` · ${invite.data.builtYear}`}
            {invite.unitsCount > 0 && ` · ${invite.unitsCount} unidades`}
          </p>
        </Box>
        <Box icon={Lock}>
          <p>
            Nada fica ativo sem você. Se aceitar, o edifício fica no Zelo com <strong>você como responsável</strong> e os dados continuam do
            condomínio. Você escolhe o que a administradora pode fazer e pode encerrar o acesso quando quiser. Ela nunca vê as unidades dos moradores.
          </p>
        </Box>

        {!user ? (
          <>
            <p className="text-sm text-stone-600">
              Para conferir e aceitar, entre ou crie uma conta com o e-mail <strong>{invite.email}</strong>.
            </p>
            <Link to="/criar-conta" search={{ redirect: here, email: invite.email }} className={buttonClass({ block: true, size: 'lg' })}>
              <UserPlus className="size-5" aria-hidden /> Criar conta grátis
            </Link>
            <Link to="/entrar" search={{ redirect: here }} className={buttonClass({ variant: 'secondary', block: true, size: 'lg' })}>
              Já tenho conta
            </Link>
            <DeclineButton token={token} onDone={() => setDeclined(true)} />
          </>
        ) : sameEmail ? (
          <AcceptForm token={token} invite={invite} onDeclined={() => setDeclined(true)} />
        ) : (
          <WrongAccount email={invite.email} current={user.email} here={here} token={token} onDeclined={() => setDeclined(true)} />
        )}
      </div>
    </AuthLayout>
  );
}

function WrongAccount({ email, current, here, token, onDeclined }: { email: string; current: string; here: string; token: string; onDeclined: () => void }) {
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <>
      <Alert tone="warning">
        Este convite é para {email}, mas você entrou como {current}.
      </Alert>
      <Button
        variant="secondary"
        block
        size="lg"
        loading={logout.isPending}
        onClick={async () => {
          await logout.mutateAsync();
          await navigate({ to: '/entrar', search: { redirect: here } });
        }}
      >
        Sair e entrar com {email}
      </Button>
      <DeclineButton token={token} onDone={onDeclined} />
    </>
  );
}

const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : Number(s);
};
const text = (v: FormDataEntryValue | null) => String(v ?? '').trim() || null;

function AcceptForm({ token, invite, onDeclined }: { token: string; invite: BuildingInvitePreview; onDeclined: () => void }) {
  const accept = useAcceptBuildingDraft();
  const navigate = useNavigate();
  const own = invite.ownBuildings ?? [];
  const firstMatch = own.find((b) => b.match);
  const [mode, setMode] = useState<'new' | 'existing'>(firstMatch ? 'existing' : 'new');
  const [buildingId, setBuildingId] = useState(firstMatch?.id ?? own[0]?.id ?? '');
  const [access, setAccess] = useState<ManagementAccess>(invite.proposedAccess);
  const [declaration, setDeclaration] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const d = invite.data;
  const chosen = own.find((b) => b.id === buildingId);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    let target: { mode: 'new'; data: BuildingDraftData } | { mode: 'existing'; buildingId: string };
    if (mode === 'new') {
      const from = num(f.get('fromFloor'));
      const to = num(f.get('toFloor'));
      const per = num(f.get('perFloor'));
      target = {
        mode: 'new',
        data: {
          name: String(f.get('name') ?? '').trim(),
          street: text(f.get('street')),
          streetNumber: text(f.get('streetNumber')),
          neighborhood: text(f.get('neighborhood')),
          postalCode: text(f.get('postalCode')),
          city: text(f.get('city')),
          state: (text(f.get('state')) as BuildingDraftData['state']) ?? null,
          builtYear: num(f.get('builtYear')),
          units: from !== null && to !== null && per !== null ? { fromFloor: from, toFloor: to, perFloor: per } : null,
        },
      };
    } else {
      target = { mode: 'existing', buildingId };
    }
    setFields({});
    try {
      const { buildingId: id } = await accept.mutateAsync({ token, access, target, declaration: declaration as true });
      await navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: id }, search: { aba: 'administradora' }, replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields);
      requestAnimationFrame(() => document.getElementById('accept-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      {accept.isError && (
        <div id="accept-error">
          <Alert tone="error">{errorMessage(accept.error)}</Alert>
        </div>
      )}
      {own.length > 0 && (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-stone-800">Este edifício já está no Zelo?</legend>
          <div className="grid gap-2">
            <Choice checked={mode === 'existing'} onChange={() => setMode('existing')} title="Sim, usar o edifício que já tenho">
              O histórico, os documentos e os dossiês continuam como estão. Nada é duplicado.
            </Choice>
            <Choice checked={mode === 'new'} onChange={() => setMode('new')} title="Não, criar um edifício novo">
              Com os dados abaixo, que você pode corrigir.
            </Choice>
          </div>
        </fieldset>
      )}
      {mode === 'existing' ? (
        <div className="space-y-2">
          <SelectField label="Edifício" value={buildingId} onChange={(e) => setBuildingId(e.target.value)}>
            {own.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.city ? ` · ${b.city}` : ''}
                {b.match ? ' (parece ser o mesmo)' : ''}
              </option>
            ))}
          </SelectField>
          {chosen?.currentOrganization && (
            <Alert tone="warning">
              Este edifício hoje está com {chosen.currentOrganization}. Ao aceitar, aquele acesso é encerrado e substituído por {invite.organizationName}.
            </Alert>
          )}
        </div>
      ) : (
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold text-stone-900">Confira e corrija os dados</legend>
          <Field label="Nome do edifício" name="name" defaultValue={d.name} error={fields['target.data.name']} required />
          <div className="grid gap-3 sm:grid-cols-[1fr_6rem]">
            <Field label="Rua" name="street" defaultValue={d.street ?? ''} />
            <Field label="Número" name="streetNumber" defaultValue={d.streetNumber ?? ''} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bairro" name="neighborhood" defaultValue={d.neighborhood ?? ''} />
            <Field label="CEP" name="postalCode" inputMode="numeric" defaultValue={d.postalCode ?? ''} error={fields['target.data.postalCode']} />
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_5rem_6rem]">
            <Field label="Cidade" name="city" defaultValue={d.city ?? ''} />
            <SelectField label="UF" name="state" defaultValue={d.state ?? ''}>
              <option value="">—</option>
              {BR_STATES.map((uf) => (
                <option key={uf}>{uf}</option>
              ))}
            </SelectField>
            <Field label="Ano" name="builtYear" inputMode="numeric" defaultValue={d.builtYear ?? ''} error={fields['target.data.builtYear']} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Do andar" name="fromFloor" inputMode="numeric" defaultValue={d.units?.fromFloor ?? ''} />
            <Field label="Até o andar" name="toFloor" inputMode="numeric" defaultValue={d.units?.toFloor ?? ''} error={fields['target.data.units.toFloor']} />
            <Field label="Por andar" name="perFloor" inputMode="numeric" defaultValue={d.units?.perFloor ?? ''} error={fields['target.data.units.perFloor']} />
          </div>
          <p className="text-[13px] text-stone-500">As unidades são criadas só com a numeração; os moradores entram depois, pelo código de cada unidade.</p>
        </fieldset>
      )}
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-stone-800">O que a administradora pode fazer</legend>
        <div className="grid gap-2">
          {(Object.keys(MANAGEMENT_ACCESS) as ManagementAccess[]).map((a) => (
            <Choice key={a} checked={access === a} onChange={() => setAccess(a)} title={a === 'editor' ? 'Gestão' : 'Consulta'}>
              {capitalize(MANAGEMENT_ACCESS[a].replace(/^[^:]+: /, ''))}
              {a === invite.proposedAccess && ' (o que ela pediu)'}
            </Choice>
          ))}
        </div>
        <p className="mt-1.5 text-[13px] text-stone-500">
          Em nenhum caso ela gera dossiês, convida pessoas, apaga o edifício ou vê as unidades dos moradores.
        </p>
      </fieldset>
      <div className="rounded-lg bg-stone-50 p-3 ring-1 ring-stone-200 ring-inset">
        <Checkbox
          label="Declaro que sou o síndico deste condomínio, ou estou autorizado por ele, para cadastrá-lo no Zelo e autorizar esta administradora."
          checked={declaration}
          onChange={(e) => setDeclaration(e.target.checked)}
        />
        <p className="mt-2 flex gap-2 text-[13px] text-stone-500">
          <Scale className="size-4 shrink-0" aria-hidden />
          A declaração fica registrada com data e hora. Ela não substitui a ata de eleição nem o contrato com a administradora.
        </p>
      </div>
      <Button type="submit" block size="lg" loading={accept.isPending} disabled={!declaration || (mode === 'existing' && !buildingId)}>
        Aceitar e assumir o edifício
      </Button>
      <DeclineButton token={token} onDone={onDeclined} />
    </form>
  );
}

function Choice({ checked, onChange, title, children }: { checked: boolean; onChange: () => void; title: string; children: ReactNode }) {
  return (
    <label
      className={cn(
        'cursor-pointer rounded-lg p-3 ring-1 transition-colors ring-inset has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600',
        checked ? 'bg-brand-50 ring-brand-500' : 'ring-stone-300 hover:bg-stone-50',
      )}
    >
      <input type="radio" checked={checked} onChange={onChange} className="sr-only" />
      <span className="block text-sm font-semibold text-stone-900">{title}</span>
      <span className="mt-0.5 block text-[13px] leading-snug text-stone-600">{children}</span>
    </label>
  );
}

function DeclineButton({ token, onDone }: { token: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<DeclineReason>('not_manager');
  const decline = useDeclineBuildingDraft();
  return (
    <>
      <Button type="button" variant="ghost" block onClick={() => setOpen(true)}>
        Recusar o convite
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Recusar o convite?"
        description="A administradora é avisada, nenhum edifício é criado e o seu nome e e-mail são apagados do pré-cadastro."
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={decline.isPending}
              onClick={async () => {
                try {
                  await decline.mutateAsync({ token, reason });
                  setOpen(false);
                  onDone();
                } catch {
                  /* a mensagem aparece abaixo */
                }
              }}
            >
              Recusar
            </Button>
          </>
        }
      >
        {decline.isError && <Alert tone="error">{errorMessage(decline.error)}</Alert>}
        <SelectField label="Motivo" value={reason} onChange={(e) => setReason(e.target.value as DeclineReason)}>
          {(Object.keys(DECLINE_REASONS) as DeclineReason[]).map((r) => (
            <option key={r} value={r}>
              {DECLINE_REASONS[r]}
            </option>
          ))}
        </SelectField>
      </Dialog>
    </>
  );
}
