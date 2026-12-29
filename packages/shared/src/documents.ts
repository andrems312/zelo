import { z } from 'zod';
import { diffDays, type IsoDate } from './dates';
import { isoDateSchema, optionalText, patchSchema } from './properties';
import type { Attachment } from './records';

// ---------------------------------------------------------------------------
// Documentos do imóvel: a "pasta" que acompanha o imóvel (e o passaporte dele).
// ---------------------------------------------------------------------------

/** Tipos de documento, na ordem em que aparecem na tela. */
export const DOCUMENT_TYPES = {
  deed: 'Escritura',
  registry: 'Matrícula do imóvel',
  occupancy: 'Habite-se',
  owner_manual: 'Manual do proprietário',
  floor_plan: 'Planta ou projeto',
  technical_responsibility: 'ART ou RRT',
  inspection_report: 'Laudo ou vistoria',
  fire_certificate: 'AVCB ou CLCB',
  insurance: 'Apólice de seguro',
  property_tax: 'IPTU',
  condominium: 'Convenção ou regimento do condomínio',
  minutes: 'Ata de assembleia',
  contract: 'Contrato',
  other: 'Outro',
} as const;
export type DocumentType = keyof typeof DOCUMENT_TYPES;

const documentTypeEnum = z.enum(Object.keys(DOCUMENT_TYPES) as [DocumentType, ...DocumentType[]], {
  error: 'Escolha o tipo do documento.',
});

/** Limite por imóvel: sobra espaço para décadas de papéis. */
export const MAX_DOCUMENTS_PER_PROPERTY = 300;
/**
 * Prazo para corrigir um engano: excluir o documento (ou um arquivo dele) só vale até lá.
 * Depois, o documento só pode ser arquivado: a memória do imóvel não some sem rastro.
 */
export const DOCUMENT_UNDO_HOURS = 48;

export const documentInput = z.object({
  type: documentTypeEnum,
  title: z
    .string({ error: 'Dê um nome ao documento.' })
    .trim()
    .min(2, 'Use pelo menos 2 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  issuedOn: isoDateSchema.nullable().optional(),
  expiresOn: isoDateSchema.nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
  /** Só no edifício: o documento aparece no painel dos moradores (docs/EDIFICIOS.md). */
  residentsVisible: z.boolean().default(false),
});
export type DocumentInput = z.input<typeof documentInput>;
export const updateDocumentInput = patchSchema(documentInput);

export type DocumentValidity = 'none' | 'valid' | 'expiring' | 'expired';
/** A partir de quantos dias antes do vencimento o documento aparece como "vencendo". */
export const DOCUMENT_SOON_DAYS = 60;
/**
 * Antecedência do aviso de documento vencendo. Renovar AVCB, seguro ou laudo leva
 * semanas, por isso o aviso sai junto com o selo "vence em": 60 dias antes.
 */
export const DOCUMENT_REMIND_DAYS = DOCUMENT_SOON_DAYS;
/** Depois de vencido, o aviso "venceu" só sai nos primeiros dias (evita avisar de documentos velhos já cadastrados vencidos). */
export const DOCUMENT_EXPIRED_NOTICE_DAYS = 7;

export function documentValidity(expiresOn: IsoDate | null, today: IsoDate): DocumentValidity {
  if (!expiresOn) return 'none';
  const days = diffDays(today, expiresOn);
  if (days < 0) return 'expired';
  if (days <= DOCUMENT_SOON_DAYS) return 'expiring';
  return 'valid';
}

export interface PropertyDocument {
  id: string;
  propertyId: string;
  type: DocumentType;
  title: string;
  issuedOn: IsoDate | null;
  expiresOn: IsoDate | null;
  validity: DocumentValidity;
  notes: string | null;
  residentsVisible: boolean;
  createdAt: string;
  createdByName: string | null;
  /** Arquivado: fora da lista principal, mas guardado. */
  archivedAt: string | null;
  /** Ainda dentro do prazo para excluir. */
  deletable: boolean;
  attachments: (Attachment & { deletable: boolean })[];
}

/** Documento vencido ou vencendo, para o painel inicial. */
export interface ExpiringDocument {
  id: string;
  propertyId: string;
  propertyName: string;
  type: DocumentType;
  title: string;
  expiresOn: IsoDate;
}

export type DocumentEventAction = 'created' | 'updated' | 'archived' | 'unarchived' | 'file_added' | 'file_removed';

/** Uma linha do registro de alterações do documento. Em "updated", `changes` traz o antes e o depois de cada campo. */
export interface DocumentEvent {
  id: string;
  action: DocumentEventAction;
  changes: Record<string, { from: unknown; to: unknown }> | { filename?: string } | null;
  /** null: alguém de um período de proprietário anterior, ou conta encerrada. */
  userName: string | null;
  createdAt: string;
}

/** Nomes dos campos de documento, para o registro de alterações. */
export const DOCUMENT_FIELD_LABELS: Record<string, string> = {
  type: 'Tipo',
  title: 'Nome',
  issuedOn: 'Emitido em',
  expiresOn: 'Vence em',
  notes: 'Observações',
  residentsVisible: 'Visível aos moradores',
};
