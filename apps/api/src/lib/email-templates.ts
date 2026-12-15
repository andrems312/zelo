import type { MailMessage } from './mailer';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Layout simples, com estilos inline, compatível com a maioria dos clientes de e-mail. */
function layout(opts: { title: string; intro: string; cta: string; url: string; outro: string }) {
  const { title, intro, cta, url, outro } = opts;
  return `<!doctype html>
<html lang="pt-BR"><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:20px;font-weight:bold;color:#1a5c4c;padding-bottom:24px">Zelo</td></tr>
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:12px">${escapeHtml(title)}</td></tr>
<tr><td style="font-size:15px;line-height:1.6;padding-bottom:24px">${escapeHtml(intro)}</td></tr>
<tr><td style="padding-bottom:24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">${escapeHtml(cta)}</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#57534e">${escapeHtml(outro)}<br><br>Se o botão não funcionar, copie este endereço no navegador:<br><span style="word-break:break-all">${escapeHtml(url)}</span></td></tr>
</table></td></tr></table></body></html>`;
}

export function verifyEmailMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! Confirme seu e-mail para garantir que os lembretes de manutenção e os avisos de garantia cheguem até você.`;
  const outro = 'O link vale por 48 horas. Se você não criou uma conta no Zelo, ignore esta mensagem.';
  return {
    to,
    subject: 'Confirme seu e-mail no Zelo',
    text: `${intro}\n\nConfirme aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Confirme seu e-mail', intro, cta: 'Confirmar e-mail', url, outro }),
  };
}

export function resetPasswordMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! Recebemos um pedido para redefinir a senha da sua conta no Zelo.`;
  const outro =
    'O link vale por 1 hora e só pode ser usado uma vez. Se não foi você, ignore esta mensagem: sua senha continua a mesma.';
  return {
    to,
    subject: 'Redefinição de senha do Zelo',
    text: `${intro}\n\nCrie uma nova senha aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Redefina sua senha', intro, cta: 'Criar nova senha', url, outro }),
  };
}

export function passwordChangedMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! A senha da sua conta no Zelo acabou de ser alterada e as outras sessões foram encerradas.`;
  const outro = 'Se não foi você, redefina sua senha imediatamente pelo link acima.';
  return {
    to,
    subject: 'Sua senha do Zelo foi alterada',
    text: `${intro}\n\nNão foi você? Redefina a senha: ${url}\n\n${outro}`,
    html: layout({ title: 'Senha alterada', intro, cta: 'Não fui eu', url, outro }),
  };
}
