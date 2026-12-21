import { queryOptions, useMutation } from '@tanstack/react-query';
import type {
  CancelIssueInput,
  Issue,
  IssueDetail,
  IssueInput,
  IssueQuoteInput,
  ResolveIssueInput,
  UpdateIssueInput,
} from '@zelo/shared';
import { useInvalidateProof } from '@/features/records/queries';
import { api } from '@/lib/api';

/** Filtro de situação das listas: em andamento, concluídas, canceladas ou todas. */
export type IssueFilter = 'active' | 'done' | 'canceled' | 'all';

export const issuesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['issues', { propertyId }],
    queryFn: () => api<{ issues: Issue[] }>('GET', `/properties/${propertyId}/issues`).then((r) => r.issues),
  });

/** Visão geral: as solicitações de todos os imóveis. */
export const allIssuesQuery = (propertyId?: string) =>
  queryOptions({
    queryKey: ['issues', 'all', { propertyId }],
    queryFn: () =>
      api<{ issues: Issue[] }>('GET', `/issues${propertyId ? `?propertyId=${propertyId}` : ''}`).then((r) => r.issues),
  });

export const issueQuery = (id: string) =>
  queryOptions({
    queryKey: ['issues', 'detail', id],
    queryFn: () => api<{ issue: IssueDetail }>('GET', `/issues/${id}`).then((r) => r.issue),
  });

/** Cria (sem id) ou edita uma solicitação. */
export function useSaveIssue(propertyId: string, id?: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: IssueInput | UpdateIssueInput) =>
      (id
        ? api<{ issue: Issue }>('PATCH', `/issues/${id}`, input)
        : api<{ issue: Issue }>('POST', `/properties/${propertyId}/issues`, input)
      ).then((r) => r.issue),
    onSuccess: invalidate,
  });
}

/** Registrar no histórico (e concluir, se ainda estava em andamento). */
export function useResolveIssue(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: ResolveIssueInput) =>
      api<{ issue: Issue; recordId: string }>('POST', `/issues/${id}/resolve`, input),
    onSuccess: invalidate,
  });
}

/** Ações da solicitação que não têm formulário próprio. */
export function useIssueAction(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (
      a:
        | { type: 'complete' }
        | { type: 'reopen' }
        | { type: 'cancel'; input: CancelIssueInput }
        | { type: 'status'; status: UpdateIssueInput['status'] }
        | { type: 'note'; text: string }
        | { type: 'addQuote'; input: IssueQuoteInput }
        | { type: 'approveQuote'; quoteId: string }
        | { type: 'rejectQuote'; quoteId: string }
        | { type: 'removeQuote'; quoteId: string },
    ) => {
      switch (a.type) {
        case 'complete':
          return api('POST', `/issues/${id}/complete`);
        case 'reopen':
          return api('POST', `/issues/${id}/reopen`);
        case 'cancel':
          return api('POST', `/issues/${id}/cancel`, a.input);
        case 'status':
          return api('PATCH', `/issues/${id}`, { status: a.status });
        case 'note':
          return api('POST', `/issues/${id}/notes`, { text: a.text });
        case 'addQuote':
          return api('POST', `/issues/${id}/quotes`, a.input);
        case 'approveQuote':
          return api('POST', `/issues/${id}/quotes/${a.quoteId}/approve`);
        case 'rejectQuote':
          return api('POST', `/issues/${id}/quotes/${a.quoteId}/reject`);
        case 'removeQuote':
          return api('DELETE', `/issues/${id}/quotes/${a.quoteId}`);
      }
    },
    onSuccess: invalidate,
  });
}
