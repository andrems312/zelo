import { addDays, type IsoDate } from './dates';
import { ISSUE_STATUSES, type IssueEventAction, type IssueStatus } from './issues';

/**
 * Central de notificações. Cada aviso é de um tipo (`kind`); os tipos se agrupam em
 * categorias para filtrar. Um tipo novo entra aqui (tipo, categoria e texto) e no gerador
 * correspondente na API; a central e o sino já o mostram.
 */

export const NOTIFICATION_KINDS = [
  'due_soon',
  'overdue',
  'warranty_expiring',
  'document_expiring',
  'document_expired',
  'issue_awaiting_approval',
  'issue_scheduled',
  'issue_update',
  'bill_due_soon',
  'bill_overdue',
  'policy_expiring',
  'rent_overdue',
  'building_document_shared',
  'building_meeting_shared',
  'building_request_update',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_CATEGORIES = {
  maintenance: 'Manutenção',
  requests: 'Solicitações',
  warranty: 'Garantias',
  documents: 'Documentos',
  finance: 'Contas',
  building: 'Edifício',
} as const;
export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;

export const NOTIFICATION_KIND_CATEGORY: Record<NotificationKind, NotificationCategory> = {
  due_soon: 'maintenance',
  overdue: 'maintenance',
  warranty_expiring: 'warranty',
  document_expiring: 'documents',
  document_expired: 'documents',
  issue_awaiting_approval: 'requests',
  issue_scheduled: 'requests',
  issue_update: 'requests',
  bill_due_soon: 'finance',
  bill_overdue: 'finance',
  policy_expiring: 'documents',
  rent_overdue: 'finance',
  building_document_shared: 'building',
  building_meeting_shared: 'building',
  building_request_update: 'building',
};

export function kindsOf(category: NotificationCategory): NotificationKind[] {
  return NOTIFICATION_KINDS.filter((k) => NOTIFICATION_KIND_CATEGORY[k] === category);
}

/** Tipos que já iam no e-mail diário. Os novos ficam só na central nesta etapa. */
export const EMAIL_NOTIFICATION_KINDS = [
  'due_soon',
  'overdue',
  'warranty_expiring',
  'document_expiring',
  'document_expired',
  'bill_due_soon',
  'bill_overdue',
  'policy_expiring',
  'rent_overdue',
  // O edifício liberou algo aos moradores (só para quem deixou ligados os avisos do edifício).
  'building_document_shared',
  'building_meeting_shared',
  'building_request_update',
] as const satisfies readonly NotificationKind[];

/** O que a gestão faz na solicitação de um morador e avisa quem a abriu (sem os comentários). */
export const RESIDENT_NOTIFIED_ACTIONS = ['status_changed', 'completed', 'canceled', 'reopened'] as const satisfies readonly IssueEventAction[];

/** Antecedência do aviso de visita ou serviço marcado numa solicitação. */
export const ISSUE_SCHEDULE_NOTICE_DAYS = 3;

/** Acontecimentos de uma solicitação que avisam as outras pessoas do imóvel. */
export const NOTIFIED_ISSUE_ACTIONS = [
  'created',
  'quote_approved',
  'status_changed',
  'completed',
  'canceled',
  'reopened',
  'note',
] as const satisfies readonly IssueEventAction[];

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  category: NotificationCategory;
  /** O assunto do aviso: abre o registro certo. */
  taskId: string | null;
  equipmentId: string | null;
  recordId: string | null;
  documentId: string | null;
  issueId: string | null;
  expenseId: string | null;
  policyId: string | null;
  leaseId: string | null;
  /** Assembleia liberada aos moradores (o painel do edifício a mostra). */
  meetingId: string | null;
  propertyId: string;
  propertyName: string;
  /** Nome do assunto (a tarefa, o documento, a solicitação...). */
  title: string;
  dueDate: IsoDate;
  data: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function day(date: IsoDate) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
function money(v: unknown) {
  return typeof v === 'number' ? `R$ ${(v / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
}

/**
 * O que o aviso diz, em uma frase curta (`headline`) e um complemento (`detail`).
 * `urgent` pede destaque: algo venceu, a visita é hoje ou amanhã, ou a solicitação é urgente.
 */
export function describeNotification(
  n: Pick<AppNotification, 'kind' | 'title' | 'dueDate' | 'data'>,
  today: IsoDate,
): { headline: string; detail: string; urgent: boolean } {
  const d = n.data ?? {};
  const who = typeof d.actorName === 'string' && d.actorName ? d.actorName : 'Alguém';
  const highPriority = d.priority === 'high';
  switch (n.kind) {
    case 'overdue':
      return { headline: `Manutenção atrasada: ${n.title}`, detail: `Venceu em ${day(n.dueDate)}.`, urgent: true };
    case 'due_soon':
      return {
        headline: `Manutenção chegando: ${n.title}`,
        detail: n.dueDate === today ? 'Vence hoje.' : `Vence em ${day(n.dueDate)}.`,
        urgent: n.dueDate <= addDays(today, 1),
      };
    case 'warranty_expiring':
      return { headline: `Garantia acabando: ${n.title}`, detail: `A garantia acaba em ${day(n.dueDate)}.`, urgent: false };
    case 'policy_expiring':
      return {
        headline: `Seguro vencendo: ${n.title}`,
        detail: n.dueDate < today ? `A vigência terminou em ${day(n.dueDate)}.` : `A vigência termina em ${day(n.dueDate)}. Renove ou cote outro seguro.`,
        urgent: n.dueDate <= addDays(today, 7),
      };
    case 'rent_overdue':
      return {
        headline: `Aluguel não marcado como recebido: ${n.title}`,
        detail: `Venceu em ${day(n.dueDate)}${typeof d.amountCents === 'number' ? ` (${money(d.amountCents)})` : ''}. Recebeu? Marque no contrato.`,
        urgent: false,
      };
    case 'document_expiring':
      return { headline: `Documento vencendo: ${n.title}`, detail: `Vence em ${day(n.dueDate)}.`, urgent: false };
    case 'document_expired':
      return { headline: `Documento vencido: ${n.title}`, detail: `Venceu em ${day(n.dueDate)}. Renove ou arquive.`, urgent: true };
    case 'issue_awaiting_approval':
      return {
        headline: `Orçamento esperando decisão: ${n.title}`,
        detail: withUnit('Compare os orçamentos recebidos e aprove um.', d),
        urgent: highPriority,
      };
    case 'issue_scheduled':
      return {
        headline: `Serviço marcado: ${n.title}`,
        detail: withUnit(n.dueDate === today ? 'É hoje.' : n.dueDate === addDays(today, 1) ? 'É amanhã.' : `Marcado para ${day(n.dueDate)}.`, d),
        urgent: n.dueDate <= addDays(today, 1) || highPriority,
      };
    case 'bill_due_soon':
      return {
        headline: `Conta a pagar: ${n.title}`,
        detail: [money(d.amountCents), n.dueDate === today ? 'Vence hoje.' : `Vence em ${day(n.dueDate)}.`].filter(Boolean).join(' · '),
        urgent: n.dueDate <= addDays(today, 1),
      };
    case 'bill_overdue':
      return {
        headline: `Conta atrasada: ${n.title}`,
        detail: [money(d.amountCents), `Venceu em ${day(n.dueDate)}. Já pagou? Marque como paga.`].filter(Boolean).join(' · '),
        urgent: true,
      };
    case 'issue_update':
      return {
        headline: issueUpdateHeadline(who, d, n.title),
        detail: withUnit(issueUpdateDetail(d), d),
        urgent: highPriority && d.action === 'created',
      };
    case 'building_document_shared':
      return {
        headline: `Documento do edifício: ${n.title}`,
        detail: `${buildingOf(d)} liberou este documento aos moradores. Ele está na aba Edifício.`,
        urgent: false,
      };
    case 'building_meeting_shared':
      return {
        headline: `Assembleia registrada: ${n.title}`,
        detail: `${buildingOf(d)} compartilhou as deliberações${typeof d.heldOn === 'string' ? ` da assembleia de ${day(d.heldOn)}` : ''}. Veja na aba Edifício.`,
        urgent: false,
      };
    case 'building_request_update':
      return {
        headline: residentRequestHeadline(d, n.title),
        detail: `${buildingOf(d)} atualizou a solicitação que você abriu. Acompanhe na aba Edifício.`,
        urgent: false,
      };
  }
}

function residentRequestHeadline(d: Record<string, unknown>, title: string) {
  switch (d.action as IssueEventAction) {
    case 'completed':
      return `Concluída: "${title}"`;
    case 'canceled':
      return `Cancelada: "${title}"`;
    case 'reopened':
      return `Reaberta: "${title}"`;
    default:
      return `"${title}" está ${(ISSUE_STATUSES[d.to as IssueStatus] ?? 'em andamento').toLowerCase()}`;
  }
}

const buildingOf = (d: Record<string, unknown>) => (typeof d.buildingName === 'string' && d.buildingName ? d.buildingName : 'O edifício');

/** Solicitação que veio do painel do morador: a gestão vê de que unidade. */
function withUnit(detail: string, d: Record<string, unknown>) {
  if (typeof d.unitName !== 'string' || !d.unitName) return detail;
  return [`Unidade ${d.unitName}`, detail].filter(Boolean).join(' · ');
}

function issueUpdateHeadline(who: string, d: Record<string, unknown>, title: string) {
  switch (d.action as IssueEventAction) {
    case 'created':
      return d.kind === 'incident' ? `${who} registrou a ocorrência "${title}"` : `${who} abriu a solicitação "${title}"`;
    case 'quote_approved':
      return `${who} aprovou um orçamento de "${title}"`;
    case 'status_changed':
      return `${who} marcou "${title}" como ${(ISSUE_STATUSES[d.to as IssueStatus] ?? 'atualizada').toLowerCase()}`;
    case 'completed':
      return `${who} concluiu "${title}"`;
    case 'canceled':
      return `${who} cancelou "${title}"`;
    case 'reopened':
      return `${who} reabriu "${title}"`;
    case 'note':
      return `${who} comentou em "${title}"`;
    default:
      return `${who} atualizou "${title}"`;
  }
}

function issueUpdateDetail(d: Record<string, unknown>) {
  switch (d.action as IssueEventAction) {
    case 'quote_approved':
      return [money(d.amountCents), typeof d.providerName === 'string' ? d.providerName : ''].filter(Boolean).join(' · ');
    case 'note':
      return typeof d.text === 'string' ? d.text : '';
    case 'canceled':
      return typeof d.reason === 'string' && d.reason ? `Motivo: ${d.reason}` : '';
    default:
      return '';
  }
}

/** Link privado da agenda (Google Agenda, Apple, Outlook). A URL só volta ao ser criada. */
export interface CalendarFeed {
  enabled: boolean;
  createdAt: string | null;
  url?: string;
}

/** Quantos meses à frente a agenda assinada mostra. */
export const CALENDAR_FEED_MONTHS = 12;
