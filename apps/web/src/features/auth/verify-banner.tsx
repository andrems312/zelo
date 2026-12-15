import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { useCurrentUser } from './queries';

/** Lembra o usuário de confirmar o e-mail, de onde virão os lembretes de manutenção. */
export function VerifyEmailBanner() {
  const user = useCurrentUser();
  const toast = useToast();
  const resend = useMutation({
    mutationFn: () => api('POST', '/auth/resend-verification'),
    onSuccess: () => toast.success(`Enviamos um novo link para ${user.email}.`),
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (user.emailVerified) return null;

  return (
    <Alert
      tone="warning"
      title="Confirme seu e-mail"
      className="mb-6"
      action={
        <Button
          size="sm"
          variant="secondary"
          loading={resend.isPending}
          disabled={resend.isSuccess}
          onClick={() => resend.mutate()}
        >
          {resend.isSuccess ? 'Enviado' : 'Reenviar'}
        </Button>
      }
    >
      Enviamos um link para <strong className="font-semibold">{user.email}</strong>. É por ele que chegam os
      lembretes de manutenção.
    </Alert>
  );
}
