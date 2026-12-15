import { useRef } from 'react';
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import type { LoginInput, PublicUser, RegisterInput } from '@zelo/shared';
import { api } from '@/lib/api';

/** Usuário logado, ou null. É a fonte de verdade da sessão no frontend. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async (): Promise<PublicUser | null> => {
    const { user } = await api<{ user: PublicUser | null }>('GET', '/auth/session');
    return user;
  },
  staleTime: 5 * 60 * 1000,
});

/** Para telas dentro de /app, onde o login já foi garantido pela rota. */
export function useCurrentUser(): PublicUser {
  const { data } = useSuspenseQuery(meQuery);
  // Ao sair, a sessão vira null um instante antes de a navegação para o login terminar:
  // mantemos o último usuário conhecido para a tela não quebrar nessa transição.
  const last = useRef(data);
  if (data) last.current = data;
  if (!last.current) throw new Error('useCurrentUser usado fora da área logada');
  return last.current;
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => api<{ user: PublicUser }>('POST', '/auth/login', input),
    onSuccess: ({ user }) => {
      qc.clear();
      qc.setQueryData(meQuery.queryKey, user);
    },
  });
}

export function useRegister() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RegisterInput) => api<{ user: PublicUser }>('POST', '/auth/register', input),
    onSuccess: ({ user }) => {
      qc.clear();
      qc.setQueryData(meQuery.queryKey, user);
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('POST', '/auth/logout'),
    onSettled: () => {
      // Remove todos os dados em cache da conta que saiu.
      qc.clear();
      qc.setQueryData(meQuery.queryKey, null);
    },
  });
}
