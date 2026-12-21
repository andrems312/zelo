import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  CreateDossierInput,
  CreateInviteInput,
  CreateTransferInput,
  Dossier,
  FinanceSummary,
  InvitePreview,
  InviteRole,
  OwnershipEvent,
  PendingInvite,
  PropertyMember,
  PublicDossier,
  TransferOverview,
  UpdateDossierInput,
} from '@zelo/shared';
import { api } from '@/lib/api';

export const membersQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['members', { propertyId }],
    queryFn: () => api<{ members: PropertyMember[] }>('GET', `/properties/${propertyId}/members`).then((r) => r.members),
  });

export const invitesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['invites', { propertyId }],
    queryFn: () => api<{ invites: PendingInvite[] }>('GET', `/properties/${propertyId}/invites`).then((r) => r.invites),
  });

export const transferQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['transfer', { propertyId }],
    queryFn: () => api<TransferOverview>('GET', `/properties/${propertyId}/transfer`),
  });

export const ownershipQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['ownership', { propertyId }],
    queryFn: () =>
      api<{ history: OwnershipEvent[] }>('GET', `/properties/${propertyId}/ownership`).then((r) => r.history),
  });

export const invitePreviewQuery = (token: string) =>
  queryOptions({
    queryKey: ['invite-preview', token],
    queryFn: () =>
      api<{ invite: InvitePreview }>('GET', `/invites/preview?token=${encodeURIComponent(token)}`).then((r) => r.invite),
    retry: false,
    staleTime: Infinity,
  });

export const financeQuery = (propertyId: string, year: number | null) =>
  queryOptions({
    queryKey: ['finance', { propertyId, year }],
    queryFn: () =>
      api<{ finance: FinanceSummary }>('GET', `/properties/${propertyId}/finance${year ? `?year=${year}` : ''}`).then(
        (r) => r.finance,
      ),
  });

export function financeCsvUrl(propertyId: string, year: number | null) {
  return `/api/properties/${propertyId}/finance/export.csv${year ? `?year=${year}` : ''}`;
}

export const dossiersQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['dossiers', { propertyId }],
    queryFn: () => api<{ dossiers: Dossier[] }>('GET', `/properties/${propertyId}/dossiers`).then((r) => r.dossiers),
  });

export const publicDossierQuery = (code: string) =>
  queryOptions({
    queryKey: ['public-dossier', code],
    queryFn: () =>
      api<{ dossier: PublicDossier }>('GET', `/public/dossiers/${encodeURIComponent(code)}`).then((r) => r.dossier),
    retry: false,
  });

export function dossierPdfUrl(id: string) {
  return `/api/dossiers/${id}/pdf`;
}

function useInvalidate(...keys: string[]) {
  const qc = useQueryClient();
  return () => Promise.all(keys.map((key) => qc.invalidateQueries({ queryKey: [key] })));
}

export function useInvite(propertyId: string) {
  const invalidate = useInvalidate('invites', 'onboarding');
  return useMutation({
    mutationFn: (input: CreateInviteInput) =>
      api<{ invite: PendingInvite }>('POST', `/properties/${propertyId}/invites`, input).then((r) => r.invite),
    onSuccess: invalidate,
  });
}

export function useStartTransfer(propertyId: string) {
  const invalidate = useInvalidate('invites', 'transfer');
  return useMutation({
    mutationFn: (input: CreateTransferInput) =>
      api<{ invite: PendingInvite }>('POST', `/properties/${propertyId}/transfer`, input).then((r) => r.invite),
    onSuccess: invalidate,
  });
}

export function useRevokeInvite() {
  const invalidate = useInvalidate('invites', 'transfer');
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/invites/${id}`), onSuccess: invalidate });
}

export function useChangeRole(propertyId: string) {
  const invalidate = useInvalidate('members');
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: InviteRole }) =>
      api('PATCH', `/properties/${propertyId}/members/${userId}`, { role }),
    onSuccess: invalidate,
  });
}

/** Quem sai do próprio imóvel deve navegar antes de recarregar a lista (ver LeaveCard). */
export function useRemoveMember(propertyId: string) {
  const invalidate = useInvalidate('members');
  return useMutation({
    mutationFn: (userId: string) => api('DELETE', `/properties/${propertyId}/members/${userId}`),
    onSuccess: invalidate,
  });
}

export function useAcceptInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ token, confirmTransfer }: { token: string; confirmTransfer?: boolean }) =>
      api<{ propertyId: string; kind: 'member' | 'transfer' }>('POST', '/invites/accept', { token, confirmTransfer }),
    // A conta, a lista de imóveis e tudo do imóvel mudam: recarrega.
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useDeclineInvite() {
  return useMutation({ mutationFn: (token: string) => api('POST', '/invites/decline', { token }) });
}

export function useCreateDossier(propertyId: string) {
  const invalidate = useInvalidate('dossiers', 'onboarding', 'transfer');
  return useMutation({
    mutationFn: (input: CreateDossierInput) =>
      api<{ dossier: Dossier }>('POST', `/properties/${propertyId}/dossiers`, input).then((r) => r.dossier),
    onSuccess: invalidate,
  });
}

export function useUpdateDossier(id: string) {
  const invalidate = useInvalidate('dossiers');
  return useMutation({
    mutationFn: (input: UpdateDossierInput) =>
      api<{ dossier: Dossier }>('PATCH', `/dossiers/${id}`, input).then((r) => r.dossier),
    onSuccess: invalidate,
  });
}

export function publicDossierFileUrl(code: string, fileId: string, download = false) {
  return `/api/public/dossiers/${encodeURIComponent(code)}/files/${fileId}${download ? '?download=1' : ''}`;
}

export function useRevokeDossier() {
  const invalidate = useInvalidate('dossiers');
  return useMutation({
    mutationFn: (id: string) => api<{ dossier: Dossier }>('POST', `/dossiers/${id}/revoke`),
    onSuccess: invalidate,
  });
}
