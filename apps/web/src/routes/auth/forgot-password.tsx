import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { MailCheck } from 'lucide-react';
import { forgotPasswordInput } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { AuthLayout } from './auth-layout';

export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    schema: forgotPasswordInput,
    initial: { email: '' },
    onSubmit: async (data) => {
      await api('POST', '/auth/forgot-password', data);
      setSentTo(data.email);
    },
  });

  const backToLogin = (
    <Link to="/entrar" className="font-semibold text-brand-700 hover:underline">
      Voltar para o login
    </Link>
  );

  if (sentTo) {
    return (
      <AuthLayout title="Confira seu e-mail" footer={backToLogin}>
        <div className="rounded-xl bg-white p-6 text-center shadow-card ring-1 ring-stone-200/70">
          <MailCheck className="mx-auto size-10 text-brand-600" aria-hidden />
          <p className="mt-4 text-[15px] leading-relaxed text-stone-700">
            Se houver uma conta para <strong className="font-semibold text-stone-900">{sentTo}</strong>, você vai
            receber um link para criar uma nova senha. O link vale por 1 hora.
          </p>
          <p className="mt-3 text-sm text-stone-500">Não chegou? Veja a caixa de spam ou tente de novo em alguns minutos.</p>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Esqueceu a senha?"
      subtitle="Informe o e-mail da sua conta e enviaremos um link para você criar uma nova senha."
      footer={backToLogin}
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="E-mail" type="email" autoComplete="email" inputMode="email" autoFocus {...form.field('email')} />
        <Button type="submit" size="lg" block loading={form.submitting}>
          Enviar link
        </Button>
      </form>
    </AuthLayout>
  );
}
