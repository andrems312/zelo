import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  BuildingHealth,
  HealthSnapshot,
  BuildingMeeting,
  BuildingPanelIssue,
  BuildingUnit,
  MeetingInput,
  UnitBuildingState,
  UnitInput,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const unitsQuery = (buildingId: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'units'],
    queryFn: () => api<{ units: BuildingUnit[] }>('GET', `/properties/${buildingId}/units`).then((r) => r.units),
  });

/** A aba Edifício da unidade: o painel, ou que ainda não há ligação. */
export const unitBuildingQuery = (unitPropertyId: string) =>
  queryOptions({
    queryKey: ['properties', unitPropertyId, 'building'],
    queryFn: () => api<{ building: UnitBuildingState }>('GET', `/properties/${unitPropertyId}/building`).then((r) => r.building),
  });

function useInvalidateUnits(buildingId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['properties', buildingId, 'units'] });
}

export function useAddUnits(buildingId: string) {
  const invalidate = useInvalidateUnits(buildingId);
  return useMutation({
    mutationFn: (units: UnitInput[]) =>
      api<{ units: BuildingUnit[]; skipped: number }>('POST', `/properties/${buildingId}/units`, { units }),
    onSuccess: invalidate,
  });
}

export function useUpdateUnit(buildingId: string) {
  const invalidate = useInvalidateUnits(buildingId);
  return useMutation({
    mutationFn: ({ id, ...input }: Partial<UnitInput> & { id: string }) => api('PATCH', `/building-units/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteUnit(buildingId: string) {
  const invalidate = useInvalidateUnits(buildingId);
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/building-units/${id}`), onSuccess: invalidate });
}

export function useUnitCode(buildingId: string) {
  const invalidate = useInvalidateUnits(buildingId);
  return useMutation({
    mutationFn: (id: string) => api<{ code: string; expiresAt: string }>('POST', `/building-units/${id}/code`),
    onSuccess: invalidate,
  });
}

export function useUnlinkUnit(buildingId: string) {
  const invalidate = useInvalidateUnits(buildingId);
  return useMutation({ mutationFn: (id: string) => api('POST', `/building-units/${id}/unlink`), onSuccess: invalidate });
}

export function useManagerHandover(buildingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api('POST', `/properties/${buildingId}/manager-handover`, { userId }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

function useInvalidatePanel(unitPropertyId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['properties', unitPropertyId, 'building'] });
}

export function useLinkBuilding(unitPropertyId: string) {
  const invalidate = useInvalidatePanel(unitPropertyId);
  return useMutation({
    mutationFn: (code: string) => api('POST', `/properties/${unitPropertyId}/building/link`, { code }),
    onSuccess: invalidate,
  });
}

export function useUnlinkBuilding(unitPropertyId: string) {
  const invalidate = useInvalidatePanel(unitPropertyId);
  return useMutation({ mutationFn: () => api('DELETE', `/properties/${unitPropertyId}/building/link`), onSuccess: invalidate });
}

export function useReportToBuilding(unitPropertyId: string) {
  const invalidate = useInvalidatePanel(unitPropertyId);
  return useMutation({
    mutationFn: (input: { title: string; description: string | null }) =>
      api<{ issue: BuildingPanelIssue }>('POST', `/properties/${unitPropertyId}/building/issues`, input),
    onSuccess: invalidate,
  });
}

export const healthQuery = (buildingId: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'health'],
    queryFn: () => api<{ health: BuildingHealth }>('GET', `/properties/${buildingId}/health`).then((r) => r.health),
  });

export const healthHistoryQuery = (buildingId: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'health', 'history'],
    queryFn: () =>
      api<{ snapshots: HealthSnapshot[] }>('GET', `/properties/${buildingId}/health/history`).then((r) => r.snapshots),
  });

export const meetingsQuery = (buildingId: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'meetings'],
    queryFn: () => api<{ meetings: BuildingMeeting[] }>('GET', `/properties/${buildingId}/meetings`).then((r) => r.meetings),
  });

export function useSaveMeeting(buildingId: string, id?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: MeetingInput) =>
      (id
        ? api<{ meeting: BuildingMeeting }>('PATCH', `/meetings/${id}`, input)
        : api<{ meeting: BuildingMeeting }>('POST', `/properties/${buildingId}/meetings`, input)
      ).then((r) => r.meeting),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['properties', buildingId] }),
  });
}

export function useDeleteMeeting(buildingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api('DELETE', `/meetings/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['properties', buildingId] }),
  });
}
