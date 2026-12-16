import { useEffect, useRef } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import type { PublicUser } from '@zelo/shared';
import { buttonClass } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { meQuery } from '@/features/auth/queries';
import { api, errorMessage } from '@/lib/api';
import { AuthLayout } from './auth-layout';

export function VerifyEmailPage() {
  const { token } = useSearch({ from: '/verificar-email' });
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const verify = useMutation({
    mutationFn: (t: string) => api<{ user: PublicUser }>('POST', '/auth/verify-email', { token: t }),
    onSuccess: ({ user }) => {
      // Atualiza o usuário em cache só se for a mesma conta logada neste navegador.
      qc.setQueryData(meQuery.queryKey, (current: PublicUser | null | undefined) =>
        current?.id === user.id ? user : current,
      );
      // "Confirme seu e-mail" é um dos primeiros passos.
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
    },
  });

  // Executa uma única vez, mesmo com o StrictMode montando o componente duas vezes.
  const started = useRef(false);
  useEffect(() => {
    if (token && !started.current) {
      started.current = true;
      verify.mutate(token);
    }
  }, [token, verify]);

  const next = me ? '/app' : '/entrar';
  const nextLabel = me ? 'Ir para o Zelo' : 'Entrar';

  if (!token || verify.isError) {
    return (
      <AuthLayout title="Não foi possível confirmar">
        <div className="space-y-6 text-center">
          <XCircle className="mx-auto size-12 text-red-500" aria-hidden />
          <p className="text-[15px] leading-relaxed text-stone-700">
            {token ? errorMessage(verify.error) : 'O link está incompleto. Abra-o exatamente como chegou no e-mail.'}
          </p>
          <p className="text-sm text-stone-500">
            {me ? 'Você pode pedir um novo link na tela inicial do app.' : 'Entre na sua conta para pedir um novo link.'}
          </p>
          <Link to={next} className={buttonClass({ size: 'lg', block: true })}>
            {nextLabel}
          </Link>
        </div>
      </AuthLayout>
    );
  }

  if (verify.isSuccess) {
    return (
      <AuthLayout title="E-mail confirmado!">
        <div className="space-y-6 text-center">
          <CheckCircle2 className="mx-auto size-12 text-brand-600" aria-hidden />
          <p className="text-[15px] leading-relaxed text-stone-700">
            Pronto. Os lembretes de manutenção e os avisos de garantia vão chegar em{' '}
            <strong className="font-semibold">{verify.data.user.email}</strong>.
          </p>
          <Link to={next} className={buttonClass({ size: 'lg', block: true })}>
            {nextLabel}
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Confirmando seu e-mail...">
      <div className="flex justify-center py-6 text-brand-700">
        <Spinner className="size-8" label="Confirmando" />
      </div>
    </AuthLayout>
  );
}
