import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AdjustRentInput,
  EndLeaseInput,
  InspectionDetail,
  InspectionInput,
  InspectionItem,
  InspectionItemInput,
  InspectionSummary,
  Lease,
  LeaseDetail,
  LeaseInput,
  ReceiveRentInput,
  TenancyView,
  UpdateInspectionInput,
  UpdateInspectionItemInput,
  UpdateLeaseInput,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const leasesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['leases', { propertyId }],
    queryFn: () => api<{ leases: Lease[] }>('GET', `/properties/${propertyId}/leases`).then((r) => r.leases),
  });

export const leaseQuery = (id: string) =>
  queryOptions({
    queryKey: ['leases', 'detail', id],
    queryFn: () => api<{ lease: LeaseDetail }>('GET', `/leases/${id}`).then((r) => r.lease),
  });

export const tenancyQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['tenancy', { propertyId }],
    queryFn: () => api<{ tenancy: TenancyView | null }>('GET', `/properties/${propertyId}/tenancy`).then((r) => r.tenancy),
  });

export const inspectionsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['inspections', { propertyId }],
    queryFn: () => api<{ inspections: InspectionSummary[] }>('GET', `/properties/${propertyId}/inspections`).then((r) => r.inspections),
  });

export const inspectionQuery = (id: string) =>
  queryOptions({
    queryKey: ['inspections', 'detail', id],
    queryFn: () => api<{ inspection: InspectionDetail }>('GET', `/inspections/${id}`).then((r) => r.inspection),
  });

/** Aluguel recebido mexe no financeiro e nos avisos; o contrato muda o que o inquilino vê. */
function useInvalidate() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['leases', 'tenancy', 'inspections', 'issues', 'professional', 'finance', 'notifications', 'overview', 'properties', 'members', 'invites', 'tasks', 'agenda'].map(
        (key) => qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

export function useSaveLease(propertyId: string, id?: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: LeaseInput | UpdateLeaseInput) =>
      (id
        ? api<{ lease: LeaseDetail }>('PATCH', `/leases/${id}`, input)
        : api<{ lease: LeaseDetail }>('POST', `/properties/${propertyId}/leases`, input)
      ).then((r) => r.lease),
    onSuccess: invalidate,
  });
}

export function useLeaseAction(id: string) {
  const invalidate = useInvalidate();
  return {
    adjust: useMutation({ mutationFn: (input: AdjustRentInput) => api('POST', `/leases/${id}/adjust`, input), onSuccess: invalidate }),
    receive: useMutation({ mutationFn: (input: ReceiveRentInput) => api('POST', `/leases/${id}/rent`, input), onSuccess: invalidate }),
    unreceive: useMutation({ mutationFn: (month: string) => api('DELETE', `/leases/${id}/rent/${month}`), onSuccess: invalidate }),
    end: useMutation({ mutationFn: (input: EndLeaseInput) => api('POST', `/leases/${id}/end`, input), onSuccess: invalidate }),
    invite: useMutation({ mutationFn: (email: string) => api('POST', `/leases/${id}/invite`, { email }), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: () => api('DELETE', `/leases/${id}`), onSuccess: invalidate }),
  };
}

export function useSaveTenantDuties(propertyId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (tenantTaskIds: string[]) => api('PUT', `/properties/${propertyId}/tenant-duties`, { tenantTaskIds }),
    onSuccess: invalidate,
  });
}

export function useCreateInspection(propertyId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: InspectionInput) =>
      api<{ inspection: InspectionDetail }>('POST', `/properties/${propertyId}/inspections`, input).then((r) => r.inspection),
    onSuccess: invalidate,
  });
}

/** Ações da vistoria: a resposta já traz a vistoria inteira, que vai direto para o cache. */
export function useInspectionAction(id: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  const put = (inspection: InspectionDetail) => {
    qc.setQueryData(inspectionQuery(id).queryKey, inspection);
    void invalidate();
  };
  const call = (method: 'POST' | 'PATCH', path: string, body?: unknown) =>
    api<{ inspection: InspectionDetail }>(method, path, body).then((r) => r.inspection);
  return {
    update: useMutation({ mutationFn: (input: UpdateInspectionInput) => call('PATCH', `/inspections/${id}`, input), onSuccess: put }),
    addItem: useMutation({ mutationFn: (input: InspectionItemInput) => call('POST', `/inspections/${id}/items`, input), onSuccess: put }),
    finalize: useMutation({ mutationFn: () => call('POST', `/inspections/${id}/finalize`), onSuccess: put }),
    reopen: useMutation({ mutationFn: () => call('POST', `/inspections/${id}/reopen`), onSuccess: put }),
    ack: useMutation({ mutationFn: (note: string | null) => call('POST', `/inspections/${id}/ack`, { note }), onSuccess: put }),
    remove: useMutation({ mutationFn: () => api('DELETE', `/inspections/${id}`), onSuccess: invalidate }),
    /** Laudo: abre uma solicitação para cada problema crítico ou médio. */
    openIssues: useMutation({
      mutationFn: () => api<{ created: number; inspection: InspectionDetail }>('POST', `/inspections/${id}/issues`),
      onSuccess: (r) => put(r.inspection),
    }),
  };
}

/** Item salvo na hora (estado, observação): atualiza só ele no cache, sem recarregar a lista. */
export function useSaveInspectionItem(inspectionId: string) {
  const qc = useQueryClient();
  const key = inspectionQuery(inspectionId).queryKey;
  return useMutation({
    mutationFn: ({ id, ...input }: UpdateInspectionItemInput & { id: string }) =>
      api<{ item: InspectionItem }>('PATCH', `/inspection-items/${id}`, input).then((r) => r.item),
    onSuccess: (item) => {
      qc.setQueryData(key, (old: InspectionDetail | undefined) => {
        if (!old) return old;
        const items = old.items.map((i) => (i.id === item.id ? item : i));
        return {
          ...old,
          items,
          filledCount: items.filter((i) => i.condition).length,
          problemCount: items.filter((i) => i.condition === 'damaged' || i.condition === 'missing').length,
          riskCounts: {
            critical: items.filter((i) => i.risk === 'critical').length,
            medium: items.filter((i) => i.risk === 'medium').length,
            minimal: items.filter((i) => i.risk === 'minimal').length,
          },
        };
      });
    },
  });
}

export function useDeleteInspectionItem(inspectionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api('DELETE', `/inspection-items/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: inspectionQuery(inspectionId).queryKey }),
  });
}
