import { z } from 'zod';
import type { IsoDate } from './dates';
import { BR_STATES, optionalText } from './properties';

// ---------------------------------------------------------------------------
// Profissional: engenheiro, arquiteto, técnico ou vistoriador que cuida de imóveis de clientes.
//
// Qualquer pessoa pode criar o perfil profissional na própria conta (autocadastro). O acesso a
// um imóvel, porém, sempre depende do proprietário: ou ele convida pelo e-mail, ou usa o código
// de conexão que o profissional passou. Não há busca pública de profissionais nem de imóveis.
// ---------------------------------------------------------------------------

export const PROFESSIONS = {
  engineer: 'Engenheiro(a)',
  architect: 'Arquiteto(a)',
  technician: 'Técnico(a)',
  inspector: 'Vistoriador(a) ou perito(a)',
  manager: 'Síndico(a) ou administrador(a)',
  other: 'Outra',
} as const;
export type Profession = keyof typeof PROFESSIONS;

export const COUNCILS = { crea: 'CREA', cau: 'CAU', cft: 'CFT', none: 'Sem registro em conselho' } as const;
export type Council = keyof typeof COUNCILS;

/** Código de conexão: 10 caracteres sem os que se confundem (0/O, 1/I/L). */
export const CONNECT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CONNECT_CODE_LENGTH = 10;
export const connectCodeSchema = z
  .string({ error: 'Informe o código.' })
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => v.length === CONNECT_CODE_LENGTH && [...v].every((c) => CONNECT_CODE_ALPHABET.includes(c)), {
    error: 'Código inválido. Confira com o profissional.',
  });

/** "ABCDE-FGHJK", mais fácil de ditar. */
export function formatConnectCode(code: string) {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

export const professionalProfileInput = z
  .object({
    profession: z.enum(Object.keys(PROFESSIONS) as [Profession, ...Profession[]], { error: 'Escolha a profissão.' }),
    council: z.enum(Object.keys(COUNCILS) as [Council, ...Council[]], { error: 'Escolha o conselho.' }).default('none'),
    registryNumber: optionalText(30, 'Número longo demais.'),
    registryState: z.enum(BR_STATES, { error: 'Escolha um estado válido.' }).nullable().optional(),
    company: optionalText(120, 'Nome longo demais.'),
    phone: optionalText(30, 'Telefone longo demais.'),
    specialties: optionalText(300, 'Texto longo demais.'),
  })
  .superRefine((v, ctx) => {
    if (v.council !== 'none' && !v.registryNumber) {
      ctx.addIssue({ code: 'custom', path: ['registryNumber'], message: 'Informe o número do registro.' });
    }
  });
export type ProfessionalProfileInput = z.input<typeof professionalProfileInput>;

export const connectProfessionalInput = z.object({ code: connectCodeSchema });

export interface ProfessionalProfile {
  profession: Profession;
  council: Council;
  registryNumber: string | null;
  registryState: string | null;
  company: string | null;
  phone: string | null;
  specialties: string | null;
}

/** O próprio perfil, com o código de conexão. */
export interface MyProfessionalProfile extends ProfessionalProfile {
  connectCode: string;
  createdAt: string;
}

/** O que o proprietário vê antes de dar acesso (pelo código) e na lista de pessoas. */
export interface ProfessionalCard extends ProfessionalProfile {
  name: string;
  /** "CREA-SP 5061234567", ou null sem registro. */
  registry: string | null;
}

/** "CREA-SP 5061234567" (o mesmo texto que vai para o responsável técnico dos serviços). */
export function registryLabel(p: Pick<ProfessionalProfile, 'council' | 'registryNumber' | 'registryState'>): string | null {
  if (p.council === 'none' || !p.registryNumber) return null;
  return `${COUNCILS[p.council]}${p.registryState ? `-${p.registryState}` : ''} ${p.registryNumber}`;
}

// ---------------------------------------------------------------------------
// Painel do profissional
// ---------------------------------------------------------------------------

export interface ClientProperty {
  propertyId: string;
  name: string;
  city: string | null;
  state: string | null;
  /** Desde quando o profissional tem acesso. */
  since: string;
  overdue: number;
  dueSoon: number;
  nextDueDate: IsoDate | null;
  openIssues: number;
  urgentIssues: number;
  draftInspections: number;
  lastServiceOn: IsoDate | null;
}

/** Um cliente (o proprietário) e os imóveis dele em que o profissional trabalha. */
export interface ProfessionalClient {
  ownerName: string;
  properties: ClientProperty[];
}

export interface ProfessionalDashboard {
  profile: MyProfessionalProfile | null;
  clients: ProfessionalClient[];
  totals: { properties: number; overdue: number; openIssues: number; draftInspections: number };
}
