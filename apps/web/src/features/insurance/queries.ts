import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ClaimInput,
  InsuranceClaim,
  InsuranceClaimDetail,
  InsurancePolicy,
  PolicyInput,
  UpdateClaimInput,
  UpdatePolicyInput,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const insuranceQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['insurance', { propertyId }],
    queryFn: () => api<{ policies: InsurancePolicy[]; claims: InsuranceClaim[] }>('GET', `/properties/${propertyId}/insurance`),
  });

export const claimQuery = (id: string) =>
  queryOptions({
    queryKey: ['insurance', 'claim', id],
    queryFn: () => api<{ claim: InsuranceClaimDetail }>('GET', `/claims/${id}`).then((r) => r.claim),
  });

/**
 * Seguro mexe em várias telas: o prêmio vira conta a pagar, a indenização vira recebimento, o
 * sinistro aparece na ocorrência e o aviso de renovação some do sino.
 */
function useInvalidate() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [['insurance'], ['finance'], ['issues'], ['notifications'], ['overview']].map((queryKey) => qc.invalidateQueries({ queryKey })),
    );
}

export function useSavePolicy(propertyId: string, id?: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: PolicyInput | UpdatePolicyInput) =>
      (id
        ? api<{ policy: InsurancePolicy }>('PATCH', `/policies/${id}`, input)
        : api<{ policy: InsurancePolicy }>('POST', `/properties/${propertyId}/policies`, input)
      ).then((r) => r.policy),
    onSuccess: invalidate,
  });
}

export function useDeletePolicy() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/policies/${id}`), onSuccess: invalidate });
}

export function useOpenClaim(propertyId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: ClaimInput) =>
      api<{ claim: InsuranceClaim }>('POST', `/properties/${propertyId}/claims`, input).then((r) => r.claim),
    onSuccess: invalidate,
  });
}

export function useUpdateClaim(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: UpdateClaimInput) => api<{ claim: InsuranceClaim }>('PATCH', `/claims/${id}`, input).then((r) => r.claim),
    onSuccess: invalidate,
  });
}

export function useClaimNote(id: string) {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (text: string) => api('POST', `/claims/${id}/notes`, { text }), onSuccess: invalidate });
}

export function useDeleteClaim() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/claims/${id}`), onSuccess: invalidate });
}
