import { z } from 'zod';
import type { Category, PropertyKind } from './catalog';
import type { ConstructionSystem, ConstructionWarrantyStatus } from './warranties';
import type { DocumentType } from './documents';
import type { IsoDate } from './dates';
import type { IssueStatus } from './issues';
import type { TaskStatus } from './plan';
import type { MemberRole } from './properties';
import { optionalText } from './properties';
import { ROLE_DESCRIPTION, ROLE_LABEL } from './sharing';

/**
 * Edifícios e condomínios (docs/EDIFICIOS.md). O edifício é um imóvel do tipo `building`; as
 * unidades são linhas dele, ligadas, quando o dono quer, ao imóvel que ele já tem no Zelo.
 * O morador nunca vira membro do edifício: vê só o painel servido pela própria unidade.
 */

export const MAX_UNITS_PER_BUILDING = 500;
/** O código de ligação vale por este tempo; depois a gestão gera outro. */
export const UNIT_CODE_DAYS = 90;
export const UNIT_CODE_LENGTH = 10;
/** Sem 0/O, 1/I/L: o código é lido em papel e digitado no celular. */
export const UNIT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Os papéis com o nome que têm no edifício. */
export const BUILDING_ROLE_LABELS: Partial<Record<MemberRole, string>> = {
  owner: 'Síndico',
  editor: 'Gestão',
  viewer: 'Conselho',
  professional: 'Profissional',
};

export const BUILDING_ROLE_HINTS: Partial<Record<MemberRole, string>> = {
  owner: 'Responde pelo edifício no Zelo: pessoas, dossiê e a troca de síndico',
  editor: 'Administradora, subsíndico ou zelador: plano, histórico, documentos, unidades e gastos',
  viewer: 'Conselho: vê tudo, inclusive os gastos, sem alterar',
  professional: 'Técnico: plano, histórico, equipamentos e vistorias, sem dinheiro',
};

/** O nome do papel conforme o tipo de imóvel (no edifício: síndico, gestão, conselho). */
export function roleLabel(role: MemberRole, kind: PropertyKind): string {
  return (kind === 'building' && BUILDING_ROLE_LABELS[role]) || ROLE_LABEL[role];
}

export function roleDescription(role: MemberRole, kind: PropertyKind): string {
  return (kind === 'building' && BUILDING_ROLE_HINTS[role]) || (ROLE_DESCRIPTION as Partial<Record<MemberRole, string>>)[role] || '';
}

/** "Bloco B · Apto 84" */
export function unitName(u: { label: string; block: string | null }): string {
  return u.block ? `${u.block} · ${u.label}` : u.label;
}

/** Normaliza o que a pessoa digitou ("abcde-fghjk", com espaços) para comparar com o código. */
export function normalizeUnitCode(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** "ABCDE-FGHJK", para ler e digitar. */
export function formatUnitCode(code: string): string {
  return code.length > 5 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

/**
 * Unidades por andar: "Apto 11" a "Apto 84" (andar e posição). Com 10 ou mais por andar, a
 * posição ganha dois dígitos ("Apto 101" a "Apto 1012").
 */
export function unitsByFloor(fromFloor: number, toFloor: number, perFloor: number, prefix = 'Apto'): { label: string; floor: string }[] {
  const out: { label: string; floor: string }[] = [];
  const width = perFloor >= 10 ? 2 : 1;
  for (let floor = fromFloor; floor <= toFloor; floor++) {
    for (let n = 1; n <= perFloor; n++) {
      out.push({ label: `${prefix} ${floor}${String(n).padStart(width, '0')}`.trim(), floor: `${floor}º` });
    }
  }
  return out;
}

const unitShape = {
  label: z
    .string({ error: 'Dê um nome à unidade.' })
    .trim()
    .min(1, 'Dê um nome à unidade.')
    .max(30, 'Use no máximo 30 caracteres.'),
  block: optionalText(30, 'Bloco longo demais.'),
  floor: optionalText(10, 'Andar longo demais.'),
};
export const unitInput = z.object(unitShape);
export type UnitInput = z.input<typeof unitInput>;
export const updateUnitInput = z.object(unitShape).partial();
export const bulkUnitsInput = z.object({
  units: z.array(unitInput).min(1, 'Informe ao menos uma unidade.').max(200, 'Cadastre no máximo 200 unidades por vez.'),
});

export const linkUnitInput = z.object({
  code: z
    .string({ error: 'Digite o código que a gestão do edifício entregou.' })
    .transform(normalizeUnitCode)
    .refine((v) => v.length === UNIT_CODE_LENGTH, 'O código tem 10 letras e números.'),
});

export const managerHandoverInput = z.object({ userId: z.uuid() });

/** Solicitação de área comum aberta pelo morador, pela unidade. */
export const residentIssueInput = z.object({
  title: z
    .string({ error: 'Descreva o problema em poucas palavras.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(2000, 'Descrição longa demais.'),
});

/** A unidade como a gestão do edifício vê: nada do imóvel nem de quem mora. */
export interface BuildingUnit {
  id: string;
  label: string;
  block: string | null;
  floor: string | null;
  linked: boolean;
  linkedAt: string | null;
  /** Há um código gerado e ainda válido (o código em si só aparece uma vez, ao gerar). */
  codeActive: boolean;
  codeExpiresAt: string | null;
}

/** A unidade ligada, como o dono dela vê no próprio imóvel. */
export interface UnitLink {
  unitId: string;
  unitName: string;
  linkedAt: string;
  buildingName: string;
}

export interface BuildingPanelTask {
  id: string;
  title: string;
  category: Category;
  nextDueDate: IsoDate;
  lastDoneOn: IsoDate | null;
  status: TaskStatus;
}

export interface BuildingPanelWarranty {
  id: string;
  system: ConstructionSystem;
  title: string;
  endsOn: IsoDate;
  status: ConstructionWarrantyStatus;
  maintenanceOverdue: boolean;
}

export interface BuildingPanelDocument {
  id: string;
  type: DocumentType;
  title: string;
  issuedOn: IsoDate | null;
  expiresOn: IsoDate | null;
  files: { id: string; filename: string; mimeType: string; sizeBytes: number }[];
}

export interface BuildingPanelService {
  id: string;
  title: string;
  category: Category;
  performedOn: IsoDate;
}

export interface BuildingPanelIssue {
  id: string;
  title: string;
  status: IssueStatus;
  requestedOn: IsoDate;
  resolvedAt: string | null;
}

/**
 * O que a pessoa da unidade vê do edifício: uma projeção escolhida, sem dinheiro, sem
 * prestadores, sem pessoas e sem as outras unidades.
 */
export interface BuildingPanel {
  link: UnitLink;
  building: {
    name: string;
    kind: PropertyKind;
    city: string | null;
    state: string | null;
    /** O síndico (só o nome), para saber com quem falar. */
    managerName: string | null;
  };
  plan: { total: number; overdue: number; tasks: BuildingPanelTask[] };
  warranties: BuildingPanelWarranty[];
  documents: BuildingPanelDocument[];
  services: BuildingPanelService[];
  /** Só as que a própria pessoa abriu por esta unidade. */
  myIssues: BuildingPanelIssue[];
}

/** O que a aba Edifício da unidade recebe: o painel, ou que ainda não há ligação. */
export type UnitBuildingState = { linked: false } | ({ linked: true } & BuildingPanel);
