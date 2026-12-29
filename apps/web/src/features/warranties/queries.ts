import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type { ConstructionWarranty, UpdateWarrantyInput, WarrantyInput } from '@zelo/shared';
import { api } from '@/lib/api';

export const warrantiesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['properties', propertyId, 'warranties'],
    queryFn: () =>
      api<{ warranties: ConstructionWarranty[] }>('GET', `/properties/${propertyId}/warranties`).then((r) => r.warranties),
  });

function useInvalidate(propertyId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['properties', propertyId, 'warranties'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
}

export function useSaveWarranty(propertyId: string, id?: string) {
  const invalidate = useInvalidate(propertyId);
  return useMutation({
    mutationFn: (input: WarrantyInput | UpdateWarrantyInput) =>
      (id
        ? api<{ warranty: ConstructionWarranty }>('PATCH', `/warranties/${id}`, input)
        : api<{ warranty: ConstructionWarranty }>('POST', `/properties/${propertyId}/warranties`, input)
      ).then((r) => r.warranty),
    onSuccess: invalidate,
  });
}

export function useDeleteWarranty(propertyId: string) {
  const invalidate = useInvalidate(propertyId);
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/warranties/${id}`), onSuccess: invalidate });
}
