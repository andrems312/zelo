import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  Attachment,
  DocumentEvent,
  DocumentInput,
  Equipment,
  EquipmentEvent,
  EquipmentInput,
  IntegrityReport,
  MemberRole,
  Provider,
  PropertyDocument,
  ProviderInput,
  CreateRecordInput,
  RecordInput,
  RetireEquipmentInput,
  ServiceRecord,
} from '@zelo/shared';
import { api, uploadFile } from '@/lib/api';

export const recordsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['records', { propertyId }],
    queryFn: () => api<{ records: ServiceRecord[] }>('GET', `/properties/${propertyId}/records`).then((r) => r.records),
  });

export const recordQuery = (id: string) =>
  queryOptions({
    queryKey: ['records', id],
    queryFn: () => api<{ record: ServiceRecord; role: MemberRole }>('GET', `/records/${id}`),
  });

export const providersQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['providers', { propertyId }],
    queryFn: () => api<{ providers: Provider[] }>('GET', `/properties/${propertyId}/providers`).then((r) => r.providers),
  });

export const equipmentQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['equipment', { propertyId }],
    queryFn: () => api<{ equipment: Equipment[] }>('GET', `/properties/${propertyId}/equipment`).then((r) => r.equipment),
  });

export function attachmentUrl(a: Pick<Attachment, 'id'>, download = false) {
  return `/api/attachments/${a.id}${download ? '?download=1' : ''}`;
}

/** Registros, prestadores e equipamentos aparecem em várias telas: atualiza tudo junto. */
/** Tudo o que um serviço, arquivo, documento ou solicitação pode mudar. */
export function useInvalidateProof() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'records',
        'providers',
        'equipment',
        'rooms',
        'documents',
        // Excluir ou anular o registro de uma solicitação desfaz o vínculo dela.
        'issues',
        // Fotos e serviço de uma reforma.
        'renovations',
        // Fotos dos itens de uma vistoria.
        'inspections',
        'tasks',
        'overview',
        'notifications',
        'properties',
        // Um registro com valor muda os gastos; apagar o de uma tarefa muda a agenda;
        // o primeiro registro ou equipamento conclui um dos primeiros passos.
        'finance',
        'agenda',
        'onboarding',
      ].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

export function useCreateRecord(propertyId: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: CreateRecordInput) =>
      api<{ record: ServiceRecord }>('POST', `/properties/${propertyId}/records`, input).then((r) => r.record),
    onSuccess: invalidate,
  });
}

/** O serviço passa a contar como uma execução da tarefa do plano. */
export function useCountAsTask(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (taskId: string) =>
      api<{ record: ServiceRecord }>('POST', `/records/${id}/count-as-task`, { taskId }).then((r) => r.record),
    onSuccess: invalidate,
  });
}

export function useUpdateRecord(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: Partial<RecordInput>) =>
      api<{ record: ServiceRecord }>('PATCH', `/records/${id}`, input).then((r) => r.record),
    onSuccess: invalidate,
  });
}

export function useDeleteRecord(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: () => api('DELETE', `/records/${id}`), onSuccess: invalidate });
}

export function useSealRecord(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: () => api<{ record: ServiceRecord }>('POST', `/records/${id}/seal`).then((r) => r.record),
    onSuccess: invalidate,
  });
}

export function useVoidRecord(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (reason: string) =>
      api<{ record: ServiceRecord }>('POST', `/records/${id}/void`, { reason }).then((r) => r.record),
    onSuccess: invalidate,
  });
}

export function useVerifyIntegrity(propertyId: string) {
  return useMutation({
    mutationFn: () =>
      api<{ report: IntegrityReport }>('GET', `/properties/${propertyId}/records/verify`).then((r) => r.report),
  });
}

export function useDeleteAttachment() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/attachments/${id}`), onSuccess: invalidate });
}

export type UploadTarget =
  | { recordId: string }
  | { equipmentId: string }
  | { documentId: string }
  | { issueId: string }
  | { renovationId: string; stage: 'before' | 'during' | 'after' }
  | { inspectionItemId: string }
  | { expenseId: string };

export function uploadAttachment(
  propertyId: string,
  target: UploadTarget,
  blob: Blob,
  name: string,
  onProgress?: (fraction: number) => void,
) {
  const query =
    'recordId' in target
      ? `recordId=${target.recordId}`
      : 'documentId' in target
        ? `documentId=${target.documentId}`
        : 'issueId' in target
          ? `issueId=${target.issueId}`
          : 'renovationId' in target
            ? `renovationId=${target.renovationId}&stage=${target.stage}`
            : 'inspectionItemId' in target
              ? `inspectionItemId=${target.inspectionItemId}`
              : 'expenseId' in target
                ? `expenseId=${target.expenseId}`
                : `equipmentId=${target.equipmentId}`;
  return uploadFile<{ attachment: Attachment }>(`/properties/${propertyId}/attachments?${query}`, blob, name, onProgress).then(
    (r) => r.attachment,
  );
}

export function useInvalidateAfterUpload() {
  return useInvalidateProof();
}

export function useSaveProvider(propertyId: string, id?: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: ProviderInput) =>
      (id
        ? api<{ provider: Provider }>('PATCH', `/providers/${id}`, input)
        : api<{ provider: Provider }>('POST', `/properties/${propertyId}/providers`, input)
      ).then((r) => r.provider),
    onSuccess: invalidate,
  });
}

export function useDeleteProvider() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/providers/${id}`), onSuccess: invalidate });
}

export function useSaveEquipment(propertyId: string, id?: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: EquipmentInput) =>
      (id
        ? api<{ equipment: Equipment }>('PATCH', `/equipment/${id}`, input)
        : api<{ equipment: Equipment }>('POST', `/properties/${propertyId}/equipment`, input)
      ).then((r) => r.equipment),
    onSuccess: invalidate,
  });
}

/** Ficha do equipamento: dados, serviços feitos nele e registro de alterações. */
export interface EquipmentDetail {
  equipment: Equipment;
  records: ServiceRecord[];
  events: EquipmentEvent[];
  role: MemberRole;
}

export const equipmentDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ['equipment', 'detail', id],
    queryFn: () => api<EquipmentDetail>('GET', `/equipment/${id}`),
  });

export function useRetireEquipment(id: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: RetireEquipmentInput | null) =>
      api<{ equipment: Equipment }>('POST', `/equipment/${id}/${input ? 'retire' : 'reactivate'}`, input ?? undefined).then(
        (r) => r.equipment,
      ),
    onSuccess: invalidate,
  });
}

export function useDeleteEquipment() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/equipment/${id}`), onSuccess: invalidate });
}

// ---------------------------------------------------------------------------
// Documentos do imóvel
// ---------------------------------------------------------------------------

export const documentsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['documents', { propertyId }],
    queryFn: () => api<{ documents: PropertyDocument[] }>('GET', `/properties/${propertyId}/documents`).then((r) => r.documents),
  });

/** Registro de alterações de um documento. A chave começa por "documents" para sair do cache junto com a lista. */
export const documentEventsQuery = (id: string) =>
  queryOptions({
    queryKey: ['documents', 'events', id],
    queryFn: () => api<{ events: DocumentEvent[] }>('GET', `/documents/${id}/events`).then((r) => r.events),
  });

export function useSaveDocument(propertyId: string, id?: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: DocumentInput) =>
      (id
        ? api<{ document: PropertyDocument }>('PATCH', `/documents/${id}`, input)
        : api<{ document: PropertyDocument }>('POST', `/properties/${propertyId}/documents`, input)
      ).then((r) => r.document),
    onSuccess: invalidate,
  });
}

export function useArchiveDocument() {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api<{ document: PropertyDocument }>('POST', `/documents/${id}/${archived ? 'archive' : 'unarchive'}`).then((r) => r.document),
    onSuccess: invalidate,
  });
}

export function useDeleteDocument() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/documents/${id}`), onSuccess: invalidate });
}
