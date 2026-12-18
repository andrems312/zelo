import { queryOptions, useMutation } from '@tanstack/react-query';
import type { Issue, IssueInput, ResolveIssueInput, UpdateIssueInput } from '@zelo/shared';
import { useInvalidateProof } from '@/features/records/queries';
import { api } from '@/lib/api';

export const issuesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['issues', { propertyId }],
    queryFn: () => api<{ issues: Issue[] }>('GET', `/properties/${propertyId}/issues`).then((r) => r.issues),
  });

/** Cria (sem id) ou edita uma pendência. */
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

export function useResolveIssue(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: ResolveIssueInput) =>
      api<{ issue: Issue; recordId: string }>('POST', `/issues/${id}/resolve`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteIssue() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/issues/${id}`), onSuccess: invalidate });
}
