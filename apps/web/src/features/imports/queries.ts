import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type { CsvMapping, ImportBatch, ImportBatchSummary, ImportRow, UpdateImportRowInput } from '@zelo/shared';
import { api, uploadFile } from '@/lib/api';

export interface AiStatus {
  enabled: boolean;
  provider: string | null;
  simulated: boolean;
  consented: boolean;
  usedThisMonth: number;
  monthlyLimit: number;
}

export const aiStatusQuery = () =>
  queryOptions({
    queryKey: ['ai', 'status'],
    queryFn: () => api<{ ai: AiStatus }>('GET', '/ai/status').then((r) => r.ai),
  });

export const importsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['imports', { propertyId }],
    queryFn: () => api<{ imports: ImportBatchSummary[] }>('GET', `/properties/${propertyId}/imports`).then((r) => r.imports),
  });

export const importQuery = (id: string) =>
  queryOptions({
    queryKey: ['imports', 'detail', id],
    queryFn: () => api<{ batch: ImportBatch }>('GET', `/imports/${id}`).then((r) => r.batch),
  });

export function useSetAiConsent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (consent: boolean) => api<{ ai: AiStatus }>('PUT', '/ai/consent', { consent }).then((r) => r.ai),
    onSuccess: (ai) => qc.setQueryData(['ai', 'status'], ai),
  });
}

export function useStartImport(propertyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { source: 'csv' | 'nfe' | 'ai'; target?: 'expense' | 'record'; file: File; onProgress?: (f: number) => void }) =>
      uploadFile<{ batch: ImportBatch }>(
        `/properties/${propertyId}/imports?source=${v.source}&target=${v.target ?? 'expense'}`,
        v.file,
        v.file.name,
        v.onProgress,
      ).then((r) => r.batch),
    onSuccess: (batch) => {
      qc.setQueryData(['imports', 'detail', batch.id], batch);
      void qc.invalidateQueries({ queryKey: ['imports', { propertyId }] });
      void qc.invalidateQueries({ queryKey: ['ai'] });
    },
  });
}

/** O lote em cache com uma linha trocada e as contagens refeitas. */
function withRow(b: ImportBatch | undefined, row: ImportRow): ImportBatch | undefined {
  if (!b) return b;
  const rows = b.rows.map((r) => (r.id === row.id ? row : r));
  const included = rows.filter((r) => r.include && r.status === 'pending');
  return {
    ...b,
    rows,
    counts: {
      ...b.counts,
      included: included.length,
      errors: included.filter((r) => r.issues.some((i) => i.level === 'error')).length,
      warnings: included.filter((r) => r.issues.some((i) => i.level === 'warning')).length,
    },
  };
}

/**
 * Uma linha mudou: atualiza só ela no lote em cache. Marcar ou desmarcar muda na hora (volta
 * atrás se o servidor recusar); o resto espera a resposta, que traz os avisos recalculados.
 */
export function useUpdateRow(batchId: string) {
  const qc = useQueryClient();
  const key = ['imports', 'detail', batchId];
  return useMutation({
    mutationFn: (v: { id: string; input: UpdateImportRowInput }) =>
      api<{ row: ImportRow }>('PATCH', `/import-rows/${v.id}`, v.input).then((r) => r.row),
    onMutate: (v) => {
      if (v.input.include === undefined || v.input.target || v.input.data) return { previous: undefined };
      const previous = qc.getQueryData<ImportBatch>(key);
      const row = previous?.rows.find((r) => r.id === v.id);
      if (row) qc.setQueryData(key, withRow(previous, { ...row, include: v.input.include }));
      // Uma releitura em andamento traria o valor antigo de volta.
      void qc.cancelQueries({ queryKey: key }, { revert: false });
      return { previous };
    },
    onError: (_err, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
    },
    onSuccess: (row) => qc.setQueryData<ImportBatch>(key, (b) => withRow(b, row)),
  });
}

function useBatchAction<V>(batchId: string, fn: (v: V) => Promise<{ batch: ImportBatch; kept?: { title: string; reason: string }[] }>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      qc.setQueryData(['imports', 'detail', batchId], r.batch);
      for (const key of ['imports', 'finance', 'records', 'equipment', 'overview', 'notifications', 'properties', 'providers']) {
        if (key !== 'imports') void qc.invalidateQueries({ queryKey: [key] });
      }
      void qc.invalidateQueries({ queryKey: ['imports', { propertyId: r.batch.propertyId }] });
    },
  });
}

export const useSetMapping = (batchId: string) =>
  useBatchAction(batchId, (mapping: CsvMapping) => api('PATCH', `/imports/${batchId}/mapping`, { mapping }));
export const useCommitImport = (batchId: string) => useBatchAction(batchId, () => api('POST', `/imports/${batchId}/commit`));
export const useUndoImport = (batchId: string) => useBatchAction(batchId, () => api('POST', `/imports/${batchId}/undo`));

export function useDiscardImport(batchId: string, propertyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('DELETE', `/imports/${batchId}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['imports', 'detail', batchId] });
      void qc.invalidateQueries({ queryKey: ['imports', { propertyId }] });
    },
  });
}
