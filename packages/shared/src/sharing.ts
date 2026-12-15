import { z } from 'zod';
import { emailSchema } from './auth';
import type { Category } from './catalog';
import type { IsoDate } from './dates';
import type { MemberRole } from './properties';

// ---------------------------------------------------------------------------
// Compartilhamento e transferência
// ---------------------------------------------------------------------------

/** Pessoas com acesso a um imóvel, contando o proprietário. */
export const MAX_MEMBERS_PER_PROPERTY = 10;
export const MAX_PENDING_INVITES = 20;
export const INVITE_TTL_DAYS = 7;

export const inviteRoleSchema = z.enum(['editor', 'viewer'], { message: 'Escolha o tipo de acesso.' });
export type InviteRole = z.infer<typeof inviteRoleSchema>;

export const ROLE_LABEL: Record<MemberRole, string> = {
  owner: 'Proprietário',
  editor: 'Pode editar',
  viewer: 'Só visualiza',
};

export const ROLE_DESCRIPTION: Record<InviteRole, string> = {
  editor: 'Registra serviços, conclui tarefas e envia fotos. Não exclui o imóvel nem convida pessoas.',
  viewer: 'Vê o plano, o histórico e os gastos, sem alterar nada.',
};

export const createInviteInput = z.object({ email: emailSchema, role: inviteRoleSchema });
export type CreateInviteInput = z.infer<typeof createInviteInput>;

export const updateMemberInput = z.object({ role: inviteRoleSchema });
export type UpdateMemberInput = z.infer<typeof updateMemberInput>;

export const createTransferInput = z.object({
  email: emailSchema,
  /** O vendedor continua vendo o histórico, só como leitura. */
  keepAccess: z.boolean().default(false),
});
export type CreateTransferInput = z.input<typeof createTransferInput>;

export const acceptInviteInput = z.object({ token: z.string().min(20).max(200) });

export type InviteKind = 'member' | 'transfer';

export interface PropertyMember {
  userId: string;
  name: string;
  /** Só aparece para o proprietário. */
  email: string | null;
  role: MemberRole;
  joinedAt: string;
  isYou: boolean;
}

export interface PendingInvite {
  id: string;
  kind: InviteKind;
  email: string;
  role: MemberRole;
  keepAccess: boolean;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface InvitePreview {
  kind: InviteKind;
  propertyName: string;
  propertyCity: string | null;
  propertyState: string | null;
  invitedByName: string | null;
  email: string;
  role: MemberRole;
  keepAccess: boolean;
  expiresAt: string;
  recordsCount: number;
}

// ---------------------------------------------------------------------------
// Gastos
// ---------------------------------------------------------------------------

export interface FinanceYear {
  year: number;
  totalCents: number;
  /** Serviços ligados a uma tarefa do plano. */
  preventiveCents: number;
  /** Reparos e serviços avulsos. */
  correctiveCents: number;
  count: number;
}

export interface FinanceSummary {
  /** Ano filtrado, ou null para todo o período. */
  year: number | null;
  years: number[];
  totalCents: number;
  preventiveCents: number;
  correctiveCents: number;
  count: number;
  /** Serviços do período sem valor informado. */
  withoutCost: number;
  byYear: FinanceYear[];
  /** Mês 1..12; só preenchido quando há ano filtrado. */
  byMonth: { month: number; preventiveCents: number; correctiveCents: number }[];
  byCategory: { category: Category; totalCents: number; count: number }[];
  /** Até 9 grupos; `providerName` null reúne os serviços sem prestador informado. */
  byProvider: { providerName: string | null; totalCents: number; count: number }[];
}

// ---------------------------------------------------------------------------
// Dossiê
// ---------------------------------------------------------------------------

export const DOSSIERS_PER_HOUR = 10;

export const createDossierInput = z.object({
  includeCosts: z.boolean().default(false),
  includePhotos: z.boolean().default(true),
});
export type CreateDossierInput = z.input<typeof createDossierInput>;

/** Alfabeto sem caracteres ambíguos (0/O, 1/I/L). */
export const DOSSIER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const DOSSIER_CODE_LENGTH = 12;

/** "ABCD2345EFGH" → "ABCD-2345-EFGH". */
export function formatDossierCode(code: string) {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

/** Aceita o código digitado com hífens, espaços ou minúsculas. Devolve null se não tiver o formato. */
export function normalizeDossierCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== DOSSIER_CODE_LENGTH) return null;
  for (const c of code) if (!DOSSIER_CODE_ALPHABET.includes(c)) return null;
  return code;
}

export interface Dossier {
  id: string;
  code: string;
  recordsCount: number;
  headHash: string | null;
  includeCosts: boolean;
  includePhotos: boolean;
  sizeBytes: number;
  createdAt: string;
  createdByName: string | null;
  revokedAt: string | null;
}

export interface PublicDossierRecord {
  seq: number;
  performedOn: IsoDate;
  title: string;
  category: Category;
  providerName: string | null;
  hash: string;
  voided: boolean;
}

export type PublicDossier =
  | { status: 'revoked'; code: string; createdAt: string; revokedAt: string }
  | {
      status: 'active';
      code: string;
      createdAt: string;
      property: { name: string; city: string | null; state: string | null };
      recordsCount: number;
      headHash: string | null;
      /**
       * A cadeia de selos continua íntegra e o último registro do dossiê ainda tem o mesmo selo:
       * nada do que está no PDF foi alterado depois.
       */
      intact: boolean;
      /** Registros selados depois da emissão do dossiê (o histórico continuou crescendo). */
      newerRecords: number;
      records: PublicDossierRecord[];
    };
