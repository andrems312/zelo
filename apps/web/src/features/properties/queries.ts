import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AgendaItem,
  AppNotification,
  CompleteTaskInput,
  IsoDate,
  MaintenanceTask,
  MemberRole,
  OpenIssueItem,
  PropertyInput,
  PropertySummary,
  TaskCompletion,
  TaskInput,
  UpdatePropertyInput,
  UpdateTaskInput,
  WarrantyItem,
  ExpiringDocument,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const propertiesQuery = queryOptions({
  queryKey: ['properties'],
  queryFn: () => api<{ properties: PropertySummary[] }>('GET', '/properties').then((r) => r.properties),
});

export const propertyQuery = (id: string) =>
  queryOptions({
    queryKey: ['properties', id],
    queryFn: () => api<{ property: PropertySummary }>('GET', `/properties/${id}`).then((r) => r.property),
  });

export const propertyTasksQuery = (id: string, includeInactive = false) =>
  queryOptions({
    queryKey: ['properties', id, 'tasks', { includeInactive }],
    queryFn: () =>
      api<{ tasks: MaintenanceTask[] }>('GET', `/properties/${id}/tasks${includeInactive ? '?includeInactive=true' : ''}`).then(
        (r) => r.tasks,
      ),
  });

export const taskQuery = (id: string) =>
  queryOptions({
    queryKey: ['tasks', id],
    queryFn: () => api<{ task: MaintenanceTask; role: MemberRole; history: TaskCompletion[] }>('GET', `/tasks/${id}`),
  });

export const overviewQuery = queryOptions({
  queryKey: ['overview'],
  queryFn: () =>
    api<{
      today: IsoDate;
      propertyCount: number;
      totals: { tasks: number; overdue: number; next7: number; next30: number; issues: number };
      overdue: AgendaItem[];
      upcoming: AgendaItem[];
      warranties: WarrantyItem[];
      documents: ExpiringDocument[];
      issues: OpenIssueItem[];
    }>('GET', '/overview'),
});

export const agendaQuery = (months: number, propertyId?: string) =>
  queryOptions({
    queryKey: ['agenda', { months, propertyId }],
    queryFn: () =>
      api<{ today: IsoDate; items: AgendaItem[]; issues: OpenIssueItem[] }>(
        'GET',
        `/agenda?months=${months}${propertyId ? `&propertyId=${propertyId}` : ''}`,
      ),
  });

export const notificationsQuery = queryOptions({
  queryKey: ['notifications'],
  queryFn: () => api<{ notifications: AppNotification[]; unread: number }>('GET', '/notifications'),
  refetchInterval: 5 * 60 * 1000,
});

/**
 * Qualquer mudança em imóvel ou tarefa afeta várias telas (resumo, agenda, listas):
 * invalidamos todas de uma vez para nada ficar desatualizado.
 */
function useInvalidatePlan() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['properties', 'tasks', 'overview', 'agenda', 'notifications', 'records', 'providers', 'finance', 'onboarding'].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

export function useCreateProperty() {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (input: PropertyInput) =>
      api<{ property: PropertySummary }>('POST', '/properties', input).then((r) => r.property),
    onSuccess: invalidate,
  });
}

export function useUpdateProperty(id: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (input: UpdatePropertyInput) =>
      api<{ property: PropertySummary }>('PATCH', `/properties/${id}`, input).then((r) => r.property),
    onSuccess: invalidate,
  });
}

export function useDeleteProperty(id: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: () => api('DELETE', `/properties/${id}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['properties', id] });
      return invalidate();
    },
  });
}

export function useCreateTask(propertyId: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (input: TaskInput) =>
      api<{ task: MaintenanceTask }>('POST', `/properties/${propertyId}/tasks`, input).then((r) => r.task),
    onSuccess: invalidate,
  });
}

export function useUpdateTask(id: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (input: UpdateTaskInput) =>
      api<{ task: MaintenanceTask }>('PATCH', `/tasks/${id}`, input).then((r) => r.task),
    onSuccess: invalidate,
  });
}

export function useDeleteTask(id: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({ mutationFn: () => api('DELETE', `/tasks/${id}`), onSuccess: invalidate });
}

export function useCompleteTask() {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: ({ taskId, ...input }: CompleteTaskInput & { taskId: string }) =>
      api<{ task: MaintenanceTask; completionId: string; recordId: string }>('POST', `/tasks/${taskId}/complete`, input),
    onSuccess: invalidate,
  });
}

export function useUndoCompletion(taskId: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (completionId: string) => api('DELETE', `/tasks/${taskId}/completions/${completionId}`),
    onSuccess: invalidate,
  });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('POST', '/notifications/read-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}
