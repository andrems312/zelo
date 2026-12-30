import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Senhas extremamente comuns que recusamos mesmo quando têm o tamanho mínimo. */
const COMMON_PASSWORDS = new Set([
  '1234567890',
  '0123456789',
  '12345678910',
  'qwertyuiop',
  'senha12345',
  'senha123456',
  'password123',
  'password1234',
  'abcdefghij',
  'abc1234567',
  'iloveyou123',
  'brasil1234',
  'mudar12345',
  'admin12345',
  '1q2w3e4r5t',
  'q1w2e3r4t5',
  'aaaaaaaaaa',
]);

export const emailSchema = z
  .string({ error: 'Informe seu e-mail.' })
  .trim()
  .toLowerCase()
  .max(254, 'E-mail longo demais.')
  .pipe(z.email({ error: 'Informe um e-mail válido.' }));

export const passwordSchema = z
  .string({ error: 'Informe uma senha.' })
  .min(PASSWORD_MIN_LENGTH, `A senha precisa ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`)
  .max(PASSWORD_MAX_LENGTH, `A senha pode ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`)
  .refine((value) => !COMMON_PASSWORDS.has(value.toLowerCase()), {
    error: 'Essa senha é muito comum. Escolha outra.',
  })
  .refine((value) => new Set(value).size >= 4, {
    error: 'Use uma senha com mais variedade de caracteres.',
  });

export const nameSchema = z
  .string({ error: 'Informe seu nome.' })
  .trim()
  .min(2, 'O nome precisa ter pelo menos 2 caracteres.')
  .max(80, 'O nome pode ter no máximo 80 caracteres.');

/** Token opaco recebido por e-mail (base64url de 32 bytes). */
export const tokenSchema = z
  .string()
  .trim()
  .min(20, 'Link inválido.')
  .max(200, 'Link inválido.');

export const registerInput = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  acceptTerms: z.literal(true, { error: 'É preciso aceitar os termos de uso.' }),
});
export type RegisterInput = z.infer<typeof registerInput>;

export const loginInput = z.object({
  email: emailSchema,
  // No login não aplicamos a política de força: só exigimos algo preenchido.
  password: z.string().min(1, 'Informe sua senha.').max(PASSWORD_MAX_LENGTH),
});
export type LoginInput = z.infer<typeof loginInput>;

export const forgotPasswordInput = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordInput>;

export const resetPasswordInput = z.object({
  token: tokenSchema,
  password: passwordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordInput>;

export const verifyEmailInput = z.object({ token: tokenSchema });
export type VerifyEmailInput = z.infer<typeof verifyEmailInput>;

export const changePasswordInput = z.object({
  currentPassword: z.string().min(1, 'Informe a senha atual.').max(PASSWORD_MAX_LENGTH),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordInput>;

export const updateProfileInput = z.object({ name: nameSchema });
export type UpdateProfileInput = z.infer<typeof updateProfileInput>;

export const updatePreferencesInput = z
  .object({
    emailReminders: z.boolean().optional(),
    /** Avisos do edifício ligado (documentos e assembleias liberados), na central e no e-mail. */
    buildingNotices: z.boolean().optional(),
  })
  .refine((v) => v.emailReminders !== undefined || v.buildingNotices !== undefined, { message: 'Nada para mudar.' });
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesInput>;

export const deleteAccountInput = z.object({
  password: z.string().min(1, 'Informe sua senha.').max(PASSWORD_MAX_LENGTH),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountInput>;

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  emailReminders: boolean;
  buildingNotices: boolean;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  device: string;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export type OnboardingStep =
  | 'property'
  | 'email'
  | 'document'
  | 'record'
  | 'equipment'
  | 'share'
  | 'dossier'
  | 'units'
  | 'residentDocs'
  | 'link'
  | 'warranty';
export const ONBOARDING_STEPS: OnboardingStep[] = ['property', 'email', 'document', 'record', 'equipment', 'share', 'dossier'];
/** Para quem começa por um edifício (síndico ou administradora): o que faz o painel dos moradores funcionar. */
export const BUILDING_ONBOARDING_STEPS: OnboardingStep[] = ['property', 'email', 'units', 'residentDocs', 'link', 'warranty', 'share'];
/** `tenant`: só mora de aluguel (sem imóvel próprio); os passos de dono não se aplicam. */
export type OnboardingTrack = 'home' | 'building' | 'tenant';
export const onboardingSteps = (track: OnboardingTrack) => (track === 'building' ? BUILDING_ONBOARDING_STEPS : ONBOARDING_STEPS);

export interface OnboardingStatus {
  /** A trilha segue o primeiro imóvel da pessoa: casa ou apartamento, ou edifício. Ou inquilino sem imóvel próprio. */
  track: OnboardingTrack;
  done: Record<OnboardingStep, boolean>;
  /** Primeiro imóvel da pessoa, para os atalhos de cada passo. */
  propertyId: string | null;
  dismissed: boolean;
}
