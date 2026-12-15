import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { loginInput } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useLogin } from '@/features/auth/queries';
import { useForm } from '@/lib/use-form';
import { AuthLayout } from './auth-layout';

export function LoginPage() {
  const search = useSearch({ from: '/entrar' });
  const navigate = useNavigate();
  const login = useLogin();
  const form = useForm({
    schema: loginInput,
    initial: { email: '', password: '' },
    onSubmit: async (data) => {
      await login.mutateAsync(data);
      await navigate({ to: safeRedirect(search.redirect), replace: true });
    },
  });

  return (
    <AuthLayout
      title="Bem-vindo de volta"
      subtitle="Entre para ver o que seu imóvel precisa."
      footer={
        <>
          Ainda não tem conta?{' '}
          <Link to="/criar-conta" search={{ redirect: search.redirect }} className="font-semibold text-brand-700 hover:underline">
            Criar conta grátis
          </Link>
        </>
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {search.reset && (
          <Alert tone="success" title="Senha redefinida">
            Entre com sua nova senha.
          </Alert>
        )}
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="E-mail" type="email" autoComplete="email" inputMode="email" autoFocus {...form.field('email')} />
        <Field
          label="Senha"
          type="password"
          autoComplete="current-password"
          labelAside={
            <Link to="/esqueci-senha" className="text-sm font-medium text-brand-700 hover:underline">
              Esqueceu a senha?
            </Link>
          }
          {...form.field('password')}
        />
        <Button type="submit" size="lg" block loading={form.submitting}>
          Entrar
        </Button>
      </form>
    </AuthLayout>
  );
}

/** Só aceita redirecionar para caminhos internos (evita "open redirect"). */
export function safeRedirect(target: string | undefined) {
  if (target && target.startsWith('/') && !target.startsWith('//')) return target;
  return '/app';
}
