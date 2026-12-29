import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { PASSWORD_MIN_LENGTH, registerInput } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Checkbox, Field } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useRegister } from '@/features/auth/queries';
import { useForm } from '@/lib/use-form';
import { AuthLayout } from './auth-layout';
import { safeRedirect } from './login';

export function RegisterPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: '/criar-conta' });
  const register = useRegister();
  // Profissional (autocadastro): depois da conta, vai direto criar o perfil e pegar o código.
  const [professional, setProfessional] = useState(false);
  const form = useForm({
    schema: registerInput,
    initial: { name: '', email: search.email ?? '', password: '', acceptTerms: false as unknown as true },
    onSubmit: async (data) => {
      await register.mutateAsync(data);
      // Quem veio por um convite volta para ele; o profissional sem convite vai para o painel.
      if (professional && !search.redirect) await navigate({ to: '/app/profissional', replace: true });
      else await navigate({ to: safeRedirect(search.redirect), replace: true });
    },
  });

  return (
    <AuthLayout
      title="Crie sua conta"
      subtitle="Grátis para o seu imóvel. Leva menos de um minuto."
      footer={
        <>
          Já tem conta?{' '}
          <Link to="/entrar" search={{ redirect: search.redirect }} className="font-semibold text-brand-700 hover:underline">
            Entrar
          </Link>
        </>
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Seu nome" autoComplete="name" autoFocus {...form.field('name')} />
        <Field label="E-mail" type="email" autoComplete="email" inputMode="email" {...form.field('email')} />
        <Field
          label="Senha"
          type="password"
          autoComplete="new-password"
          hint={`Pelo menos ${PASSWORD_MIN_LENGTH} caracteres. Uma frase fácil de lembrar funciona bem.`}
          {...form.field('password')}
        />
        {/* Quem chega por um convite já tem o papel definido nele. */}
        {!search.redirect && (
          <Checkbox
            name="professional"
            checked={professional}
            onChange={(e) => setProfessional(e.target.checked)}
            label="Sou profissional: engenheiro, arquiteto, técnico ou vistoriador que cuida de imóveis de clientes"
          />
        )}
        <Checkbox
          {...form.checkbox('acceptTerms')}
          label={
            <>
              Li e aceito os{' '}
              <Link to="/termos" target="_blank" className="font-medium text-brand-700 underline">
                Termos de Uso
              </Link>{' '}
              e a{' '}
              <Link to="/privacidade" target="_blank" className="font-medium text-brand-700 underline">
                Política de Privacidade
              </Link>
              .
            </>
          }
        />
        <Button type="submit" size="lg" block loading={form.submitting}>
          Criar conta
        </Button>
      </form>
    </AuthLayout>
  );
}
