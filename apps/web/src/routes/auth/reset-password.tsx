import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { PASSWORD_MIN_LENGTH, passwordSchema } from '@zelo/shared';
import { z } from 'zod';
import { Button, buttonClass } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { meQuery } from '@/features/auth/queries';
import { api } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { AuthLayout } from './auth-layout';

const schema = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], error: 'As senhas não são iguais.' });

export function ResetPasswordPage() {
  const { token } = useSearch({ from: '/redefinir-senha' });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const form = useForm({
    schema,
    initial: { password: '', confirm: '' },
    onSubmit: async ({ password }) => {
      await api('POST', '/auth/reset-password', { token, password });
      // A redefinição encerra todas as sessões, inclusive a deste navegador.
      qc.clear();
      qc.setQueryData(meQuery.queryKey, null);
      await navigate({ to: '/entrar', search: { reset: true }, replace: true });
    },
  });

  if (!token) {
    return (
      <AuthLayout title="Link incompleto" subtitle="Abra o link exatamente como chegou no seu e-mail, ou peça um novo.">
        <Link to="/esqueci-senha" className={buttonClass({ size: 'lg', block: true })}>
          Pedir novo link
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Crie uma nova senha" subtitle="Por segurança, você vai sair de todos os dispositivos.">
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && (
          <Alert
            tone="error"
            action={
              <Link to="/esqueci-senha" className="font-semibold underline">
                Pedir novo
              </Link>
            }
          >
            {form.formError}
          </Alert>
        )}
        <Field
          label="Nova senha"
          type="password"
          autoComplete="new-password"
          autoFocus
          hint={`Pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`}
          {...form.field('password')}
        />
        <Field label="Repita a nova senha" type="password" autoComplete="new-password" {...form.field('confirm')} />
        <Button type="submit" size="lg" block loading={form.submitting}>
          Salvar nova senha
        </Button>
      </form>
    </AuthLayout>
  );
}
