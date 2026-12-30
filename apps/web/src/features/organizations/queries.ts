import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AcceptBuildingDraftInput,
  BuildingAdministration,
  BuildingDraft,
  BuildingInvitePreview,
  CreateBuildingDraftInput,
  DeclineReason,
  BuildingManagement,
  ManagementAccess,
  MonthlyReport,
  Organization,
  OrgInvite,
  OrgInvitePreview,
  OrgMember,
  OrgRole,
  Portfolio,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const organizationsQuery = queryOptions({
  queryKey: ['organizations'],
  queryFn: () => api<{ organizations: Organization[] }>('GET', '/organizations').then((r) => r.organizations),
  staleTime: 60_000,
});

/** Participa de alguma administradora: a carteira entra no menu. */
export function useHasOrganization() {
  const orgs = useQuery(organizationsQuery);
  return Boolean(orgs.data?.length);
}

export const portfolioQuery = (orgId: string) =>
  queryOptions({
    queryKey: ['organizations', orgId, 'portfolio'],
    queryFn: () => api<{ portfolio: Portfolio }>('GET', `/organizations/${orgId}/portfolio`).then((r) => r.portfolio),
  });

export const orgMembersQuery = (orgId: string) =>
  queryOptions({
    queryKey: ['organizations', orgId, 'members'],
    queryFn: () => api<{ members: OrgMember[]; invites: OrgInvite[] }>('GET', `/organizations/${orgId}/members`),
  });

export type ManagementWithAssigned = BuildingManagement & { assigned: string[] };
export const orgManagementsQuery = (orgId: string) =>
  queryOptions({
    queryKey: ['organizations', orgId, 'managements'],
    queryFn: () => api<{ managements: ManagementWithAssigned[] }>('GET', `/organizations/${orgId}/managements`).then((r) => r.managements),
  });

export const orgInvitePreviewQuery = (token: string) =>
  queryOptions({
    queryKey: ['organization-invite', token],
    queryFn: () =>
      api<{ invite: OrgInvitePreview }>('GET', `/organization-invites/preview?token=${encodeURIComponent(token)}`).then((r) => r.invite),
    retry: false,
  });

export const administrationQuery = (buildingId: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'administration'],
    queryFn: () => api<{ administration: BuildingAdministration }>('GET', `/properties/${buildingId}/administration`).then((r) => r.administration),
  });

export const monthlyReportQuery = (buildingId: string, month: string) =>
  queryOptions({
    queryKey: ['properties', buildingId, 'reports', month],
    queryFn: () => api<{ report: MonthlyReport }>('GET', `/properties/${buildingId}/reports/monthly?month=${month}`).then((r) => r.report),
  });

export function monthlyReportPdfUrl(buildingId: string, month: string) {
  return `/api/properties/${buildingId}/reports/monthly/pdf?month=${month}`;
}

function useInvalidateOrg(_orgId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['organizations'] });
}

export function useCreateOrganization() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; taxId?: string }) => api<{ organization: Organization }>('POST', '/organizations', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organizations'] }),
  });
}

export function useUpdateOrganization(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: (input: { name?: string; taxId?: string }) => api('PATCH', `/organizations/${orgId}`, input),
    onSuccess: invalidate,
  });
}

export function useRenewOrgCode(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({ mutationFn: () => api('POST', `/organizations/${orgId}/code`), onSuccess: invalidate });
}

export function useInviteToOrg(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: (input: { email: string; role: OrgRole }) => api('POST', `/organizations/${orgId}/invites`, input),
    onSuccess: invalidate,
  });
}

export function useRevokeOrgInvite(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/organization-invites/${id}`), onSuccess: invalidate });
}

export function useAcceptOrgInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => api<{ organizationId: string }>('POST', '/organization-invites/accept', { token }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useUpdateOrgMember(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrgRole }) => api('PATCH', `/organizations/${orgId}/members/${userId}`, { role }),
    onSuccess: invalidate,
  });
}

export function useRemoveOrgMember(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api('DELETE', `/organizations/${orgId}/members/${userId}`),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useAssignTeam(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: ({ managementId, userIds }: { managementId: string; userIds: string[] }) =>
      api('PUT', `/building-managements/${managementId}/team`, { userIds }),
    onSuccess: invalidate,
  });
}

export function useLeaveBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (managementId: string) => api('DELETE', `/building-managements/${managementId}`),
    onSuccess: () => qc.invalidateQueries(),
  });
}

// Lado do edifício

export function useLookupOrganization(buildingId: string) {
  return useMutation({
    mutationFn: (code: string) =>
      api<{ organization: { name: string; taxId: string | null; buildings: number } }>(
        'POST',
        `/properties/${buildingId}/administration/lookup`,
        { code },
      ).then((r) => r.organization),
  });
}

export function useConnectOrganization(buildingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { code: string; access: ManagementAccess }) => api('POST', `/properties/${buildingId}/administration`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['properties', buildingId] }),
  });
}

export function useUpdateManagement(buildingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, access }: { id: string; access: ManagementAccess }) => api('PATCH', `/building-managements/${id}`, { access }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['properties', buildingId] }),
  });
}

export function useEndManagement(buildingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api('DELETE', `/building-managements/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['properties', buildingId] }),
  });
}

// Pré-cadastro de edifício pela administradora

export const buildingDraftsQuery = (orgId: string) =>
  queryOptions({
    queryKey: ['organizations', orgId, 'building-drafts'],
    queryFn: () => api<{ drafts: BuildingDraft[] }>('GET', `/organizations/${orgId}/building-drafts`).then((r) => r.drafts),
  });

export function useCreateBuildingDraft(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: (input: CreateBuildingDraftInput) => api<{ draft: BuildingDraft }>('POST', `/organizations/${orgId}/building-drafts`, input),
    onSuccess: invalidate,
  });
}

export function useUpdateBuildingDraft(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({
    mutationFn: ({ id, ...input }: Partial<CreateBuildingDraftInput> & { id: string }) => api('PATCH', `/building-drafts/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useResendBuildingDraft(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({ mutationFn: (id: string) => api('POST', `/building-drafts/${id}/resend`), onSuccess: invalidate });
}

export function useCancelBuildingDraft(orgId: string) {
  const invalidate = useInvalidateOrg(orgId);
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/building-drafts/${id}`), onSuccess: invalidate });
}

export const buildingInvitePreviewQuery = (token: string, userId: string | null) =>
  queryOptions({
    queryKey: ['building-invite', token, userId],
    queryFn: () =>
      api<{ invite: BuildingInvitePreview }>('GET', `/building-invites/preview?token=${encodeURIComponent(token)}`).then((r) => r.invite),
    retry: false,
  });

export function useAcceptBuildingDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AcceptBuildingDraftInput) => api<{ buildingId: string }>('POST', '/building-invites/accept', input),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useDeclineBuildingDraft() {
  return useMutation({
    mutationFn: (input: { token: string; reason: DeclineReason }) => api('POST', '/building-invites/decline', input),
  });
}
