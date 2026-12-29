import { useState } from 'react';
import { BadgeCheck, Briefcase, Search } from 'lucide-react';
import { z } from 'zod';
import {
  BR_STATES,
  COUNCILS,
  PROFESSIONS,
  connectCodeSchema,
  type Council,
  type MyProfessionalProfile,
  type ProfessionalCard,
  type Profession,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { useConnectProfessional, useLookupProfessional, useSaveProfessionalProfile } from './queries';

const blank = (s: string | undefined) => (s && s.trim() ? s.trim() : null);

const profileForm = z
  .object({
    profession: z.string().min(1, 'Escolha a profissão.'),
    council: z.string(),
    registryNumber: z.string().max(30, 'Número longo demais.'),
    registryState: z.string(),
    company: z.string().max(120, 'Nome longo demais.'),
    phone: z.string().max(30, 'Telefone longo demais.'),
    specialties: z.string().max(300, 'Texto longo demais.'),
  })
  .superRefine((v, ctx) => {
    if (v.council !== 'none' && !v.registryNumber.trim()) {
      ctx.addIssue({ code: 'custom', path: ['registryNumber'], message: 'Informe o número do registro.' });
    }
  });

/** Criar ou editar o perfil profissional (autocadastro). */
export function ProfileDialog({ profile, onClose }: { profile: MyProfessionalProfile | null; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveProfessionalProfile();
  const form = useForm({
    schema: profileForm,
    initial: {
      profession: profile?.profession ?? 'engineer',
      council: profile?.council ?? 'crea',
      registryNumber: profile?.registryNumber ?? '',
      registryState: profile?.registryState ?? '',
      company: profile?.company ?? '',
      phone: profile?.phone ?? '',
      specialties: profile?.specialties ?? '',
    },
    onSubmit: async (v) => {
      await save.mutateAsync({
        profession: v.profession as Profession,
        council: v.council as Council,
        registryNumber: blank(v.registryNumber),
        registryState: (blank(v.registryState) as (typeof BR_STATES)[number] | null) ?? null,
        company: blank(v.company),
        phone: blank(v.phone),
        specialties: blank(v.specialties),
      });
      toast.success(profile ? 'Perfil atualizado.' : 'Perfil profissional criado.');
      onClose();
    },
  });
  const hasCouncil = form.values.council !== 'none';
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={profile ? 'Perfil profissional' : 'Criar perfil profissional'}
      description="Aparece para os proprietários que derem acesso a você e assina os serviços e laudos que você registrar."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <SelectField label="Profissão" {...form.field('profession')}>
          {Object.entries(PROFESSIONS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </SelectField>
        <div className="grid gap-5 sm:grid-cols-3">
          <SelectField label="Conselho" {...form.field('council')}>
            {Object.entries(COUNCILS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
          {hasCouncil && (
            <>
              <Field label="Número do registro" autoComplete="off" inputMode="text" {...form.field('registryNumber')} />
              <SelectField label="Estado" {...form.field('registryState')}>
                <option value="">—</option>
                {BR_STATES.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </SelectField>
            </>
          )}
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Empresa (opcional)" autoComplete="organization" {...form.field('company')} />
          <Field label="Telefone (opcional)" type="tel" autoComplete="tel" inputMode="tel" {...form.field('phone')} />
        </div>
        <TextareaField
          label="Especialidades (opcional)"
          rows={2}
          placeholder="Inspeção predial, laudos, impermeabilização…"
          {...form.field('specialties')}
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            {profile ? 'Salvar' : 'Criar perfil'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Nome, profissão e registro em uma linha (lista de pessoas, confirmação do código). */
export function ProfessionalSummary({ professional }: { professional: ProfessionalCard }) {
  return (
    <span className="block text-[13px] leading-snug text-stone-600">
      <span className="inline-flex items-center gap-1 font-medium text-brand-800">
        <BadgeCheck className="size-3.5" aria-hidden />
        {PROFESSIONS[professional.profession]}
      </span>
      {professional.registry && <> · {professional.registry}</>}
      {professional.company && <> · {professional.company}</>}
    </span>
  );
}

/**
 * Dar acesso pelo código que o profissional passou. Primeiro mostra quem é o dono do código
 * (nome e registro), e só então o proprietário confirma.
 */
export function ConnectByCode({ propertyId, initialCode = '', onDone }: { propertyId: string; initialCode?: string; onDone?: () => void }) {
  const toast = useToast();
  const lookup = useLookupProfessional();
  const connect = useConnectProfessional();
  const [code, setCode] = useState(initialCode);
  const [error, setError] = useState<string | null>(null);
  const found = lookup.data;

  async function check() {
    setError(null);
    const parsed = connectCodeSchema.safeParse(code);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Código inválido.');
      return;
    }
    try {
      await lookup.mutateAsync(parsed.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function confirm() {
    try {
      const pro = await connect.mutateAsync({ propertyId, code: connectCodeSchema.parse(code) });
      toast.success(`${pro.name} agora tem acesso como profissional.`);
      lookup.reset();
      setCode('');
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      {!found ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
          className="flex flex-col gap-2 sm:flex-row sm:items-start"
        >
          <Field
            label="Código do profissional"
            className="flex-1"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="ABCDE-FGHJK"
            value={code}
            error={error ?? undefined}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
          />
          <Button type="submit" variant="secondary" className="sm:mt-7" loading={lookup.isPending}>
            <Search className="size-4" aria-hidden /> Conferir
          </Button>
        </form>
      ) : (
        <div className="rounded-lg bg-brand-50/60 p-3.5 ring-1 ring-brand-200 ring-inset">
          <p className="flex items-center gap-2 text-sm font-semibold text-stone-900">
            <Briefcase className="size-4 text-brand-700" aria-hidden /> {found.professional.name}
          </p>
          <ProfessionalSummary professional={found.professional} />
          {found.isYou ? (
            <p className="mt-2 text-sm text-red-700">Esse é o seu próprio código.</p>
          ) : (
            <p className="mt-2 text-[13px] leading-snug text-stone-600">
              Vai ver o plano, o histórico, os documentos, as solicitações, as reformas e as vistorias, e poderá registrar serviços. Não vê
              o financeiro, os seguros nem a locação.
            </p>
          )}
          {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
          <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" size="sm" onClick={() => lookup.reset()}>
              Outro código
            </Button>
            {!found.isYou && (
              <Button size="sm" loading={connect.isPending} onClick={() => void confirm()}>
                Dar acesso
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
