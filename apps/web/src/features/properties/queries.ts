import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AgendaItem,
  AppNotification,
  NotificationCategory,
  CompleteTaskInput,
  IsoDate,
  MaintenanceTask,
  MemberRole,
  OpenIssueItem,
  PropertyInput,
  PropertySummary,
  TaskCompletion,
  TaskInput,
  TrashedProperty,
  TrashPropertyInput,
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

/** Só o contador de não lidas (menu e sino). Atualiza sozinho a cada 2 minutos. */
export const notificationsQuery = queryOptions({
  queryKey: ['notifications', 'summary'],
  queryFn: () =>
    api<{ unread: number; unreadByCategory: Record<NotificationCategory, number> }>('GET', '/notifications?limit=1'),
  refetchInterval: 2 * 60 * 1000,
});

export interface NotificationPage {
  notifications: AppNotification[];
  unread: number;
  unreadByCategory: Record<NotificationCategory, number>;
  nextOffset: number | null;
}

/**
 * Qualquer mudança em imóvel ou tarefa afeta várias telas (resumo, agenda, listas):
 * invalidamos todas de uma vez para nada ficar desatualizado.
 */
function useInvalidatePlan() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['properties', 'tasks', 'overview', 'agenda', 'notifications', 'records', 'providers', 'finance', 'onboarding', 'tenancy'].map((key) =>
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

/** O proprietário confirma que os dados do imóvel estão certos (vale um ano no passaporte). */
export function useConfirmPropertyData(id: string) {
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: () => api<{ property: PropertySummary }>('POST', `/properties/${id}/confirm-data`).then((r) => r.property),
    onSuccess: invalidate,
  });
}

/** Imóveis na lixeira de que a pessoa é proprietária. */
export const trashQuery = queryOptions({
  queryKey: ['properties-trash'],
  queryFn: () => api<{ properties: TrashedProperty[] }>('GET', '/properties/trash').then((r) => r.properties),
});

/** Manda o imóvel para a lixeira (pede a senha); dá para restaurar por PROPERTY_TRASH_DAYS dias. */
export function useTrashProperty(id: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (input: TrashPropertyInput) => api('POST', `/properties/${id}/trash`, input),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['properties', id] });
      return Promise.all([invalidate(), qc.invalidateQueries({ queryKey: trashQuery.queryKey })]);
    },
  });
}

export function useRestoreProperty() {
  const qc = useQueryClient();
  const invalidate = useInvalidatePlan();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ property: PropertySummary }>('POST', `/properties/${id}/restore`).then((r) => r.property),
    onSuccess: () => Promise.all([invalidate(), qc.invalidateQueries({ queryKey: trashQuery.queryKey })]),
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

/** Marca como lidas as escolhidas, as de uma categoria ou (sem nada) todas. */
export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids?: string[]; category?: NotificationCategory } = {}) => api('POST', '/notifications/read', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useMarkNotificationUnread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api('POST', `/notifications/${id}/unread`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}
