import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  CompleteRenovationInput,
  Expense,
  Renovation,
  RenovationDetail,
  RenovationInput,
  RenovationPaymentInput,
  UpdateRenovationInput,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const renovationsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['renovations', { propertyId }],
    queryFn: () => api<{ renovations: Renovation[] }>('GET', `/properties/${propertyId}/renovations`).then((r) => r.renovations),
  });

export const renovationQuery = (id: string) =>
  queryOptions({
    queryKey: ['renovations', 'detail', id],
    queryFn: () => api<{ renovation: RenovationDetail }>('GET', `/renovations/${id}`).then((r) => r.renovation),
  });

/** Reforma mexe no financeiro (pagamentos), no Histórico (ao concluir) e nos avisos de conta. */
function useInvalidate() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['renovations', 'finance', 'records', 'notifications', 'overview', 'rooms', 'properties'].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

export function useSaveRenovation(propertyId: string, id?: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: RenovationInput | UpdateRenovationInput) =>
      (id
        ? api<{ renovation: Renovation }>('PATCH', `/renovations/${id}`, input)
        : api<{ renovation: Renovation }>('POST', `/properties/${propertyId}/renovations`, input)
      ).then((r) => r.renovation),
    onSuccess: invalidate,
  });
}

/** Muda a etapa de uma foto da reforma (antes, durante, depois). */
export function useSetPhotoStage() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, stage }: { id: string; stage: 'before' | 'during' | 'after' }) => api('PATCH', `/attachments/${id}/stage`, { stage }),
    onSuccess: invalidate,
  });
}

export function useRenovationAction(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (action: 'cancel' | 'reopen' | 'delete') =>
      action === 'delete' ? api('DELETE', `/renovations/${id}`) : api('POST', `/renovations/${id}/${action}`),
    onSuccess: invalidate,
  });
}

export function useCompleteRenovation(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: CompleteRenovationInput) =>
      api<{ renovation: RenovationDetail; recordId: string }>('POST', `/renovations/${id}/complete`, input),
    onSuccess: invalidate,
  });
}

export function useAddPayment(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: RenovationPaymentInput) =>
      api<{ expense: Expense }>('POST', `/renovations/${id}/payments`, input).then((r) => r.expense),
    onSuccess: invalidate,
  });
}
