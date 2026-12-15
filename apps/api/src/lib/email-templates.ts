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

export interface DigestItem {
  title: string;
  propertyName: string;
  dueDate: string;
  overdue: boolean;
}

function formatBrDate(iso: string) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** Resumo diário: um único e-mail com todas as manutenções que pedem atenção. */
export function remindersDigestMessage(to: string, name: string, items: DigestItem[], url: string): MailMessage {
  const overdue = items.filter((i) => i.overdue);
  const soon = items.filter((i) => !i.overdue);
  const subject =
    overdue.length > 0
      ? `${overdue.length} ${overdue.length === 1 ? 'manutenção atrasada' : 'manutenções atrasadas'} no seu imóvel`
      : `${soon.length} ${soon.length === 1 ? 'manutenção vence' : 'manutenções vencem'} esta semana`;

  const line = (i: DigestItem) => `${i.title} · ${i.propertyName} · ${i.overdue ? 'venceu em' : 'vence em'} ${formatBrDate(i.dueDate)}`;
  const textBlocks = [
    overdue.length ? `Atrasadas:\n${overdue.map((i) => `- ${line(i)}`).join('\n')}` : '',
    soon.length ? `Vencem nos próximos dias:\n${soon.map((i) => `- ${line(i)}`).join('\n')}` : '',
  ].filter(Boolean);

  const rows = (list: DigestItem[], color: string) =>
    list
      .map(
        (i) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e7e5e4">
<div style="font-size:15px;font-weight:bold;color:#1c1917">${escapeHtml(i.title)}</div>
<div style="font-size:13px;color:#57534e">${escapeHtml(i.propertyName)} · <span style="color:${color}">${i.overdue ? 'venceu em' : 'vence em'} ${formatBrDate(i.dueDate)}</span></div>
</td></tr>`,
      )
      .join('');
  const section = (title: string, list: DigestItem[], color: string) =>
    list.length
      ? `<tr><td style="font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:.04em;color:${color};padding-top:16px">${title}</td></tr>${rows(list, color)}`
      : '';

  const html = `<!doctype html>
<html lang="pt-BR"><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:20px;font-weight:bold;color:#1a5c4c;padding-bottom:24px">Zelo</td></tr>
<tr><td style="font-size:15px;line-height:1.6">Olá, ${escapeHtml(name)}! Estas manutenções pedem sua atenção:</td></tr>
${section('Atrasadas', overdue, '#b91c1c')}
${section('Vencem nos próximos dias', soon, '#b45309')}
<tr><td style="padding-top:24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">Ver no Zelo</a></td></tr>
<tr><td style="font-size:12px;line-height:1.6;color:#78716c;padding-top:24px">Você recebe este resumo porque os lembretes por e-mail estão ativados. Para desativar, acesse Configurações no Zelo.</td></tr>
</table></td></tr></table></body></html>`;

  return {
    to,
    subject,
    text: `Olá, ${name}! Estas manutenções pedem sua atenção:\n\n${textBlocks.join('\n\n')}\n\nVer no Zelo: ${url}\n\nPara desativar estes e-mails, acesse Configurações no Zelo.`,
    html,
  };
}
