import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MyProfessionalProfile, ProfessionalCard, ProfessionalDashboard, ProfessionalProfileInput } from '@zelo/shared';
import { api } from '@/lib/api';
import { propertiesQuery } from '@/features/properties/queries';

export const myProfessionalProfileQuery = queryOptions({
  queryKey: ['professional', 'profile'],
  queryFn: () => api<{ profile: MyProfessionalProfile | null }>('GET', '/professional/profile').then((r) => r.profile),
  staleTime: 5 * 60_000,
});

export const professionalDashboardQuery = queryOptions({
  queryKey: ['professional', 'dashboard'],
  queryFn: () => api<ProfessionalDashboard>('GET', '/professional/dashboard'),
});

/** Profissionais ligados ao imóvel (para escolher o responsável técnico de um serviço). */
export const propertyProfessionalsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['professional', 'property', propertyId],
    queryFn: () => api<{ professionals: ProfessionalCard[] }>('GET', `/properties/${propertyId}/professionals`).then((r) => r.professionals),
  });

export function useSaveProfessionalProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ProfessionalProfileInput) =>
      api<{ profile: MyProfessionalProfile }>('PUT', '/professional/profile', input).then((r) => r.profile),
    onSuccess: (profile) => {
      qc.setQueryData(myProfessionalProfileQuery.queryKey, profile);
      void qc.invalidateQueries({ queryKey: ['professional'] });
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
  });
}

export function useRenewConnectCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ profile: MyProfessionalProfile }>('POST', '/professional/profile/code').then((r) => r.profile),
    onSuccess: (profile) => {
      qc.setQueryData(myProfessionalProfileQuery.queryKey, profile);
      void qc.invalidateQueries({ queryKey: ['professional', 'dashboard'] });
    },
  });
}

export function useLookupProfessional() {
  return useMutation({
    mutationFn: (code: string) => api<{ professional: ProfessionalCard; isYou: boolean }>('POST', '/professional/lookup', { code }),
  });
}

export function useConnectProfessional() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ propertyId, code }: { propertyId: string; code: string }) =>
      api<{ professional: ProfessionalCard }>('POST', `/properties/${propertyId}/professionals`, { code }).then((r) => r.professional),
    onSuccess: () => Promise.all(['members', 'properties', 'professional'].map((key) => qc.invalidateQueries({ queryKey: [key] }))),
  });
}

/** Tem perfil profissional ou entrou como profissional em algum imóvel: mostra o painel de clientes. */
export function useIsProfessional() {
  const profile = useQuery(myProfessionalProfileQuery);
  const properties = useQuery(propertiesQuery);
  return Boolean(profile.data) || Boolean(properties.data?.some((p) => p.role === 'professional'));
}
