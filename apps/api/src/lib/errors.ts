import type { ApiErrorCode } from '@zelo/shared';

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TOKEN: 400,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

/** Erro de negócio com mensagem pronta para mostrar ao usuário. */
export class AppError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export const errors = {
  unauthenticated: () => new AppError('UNAUTHENTICATED', 'Sua sessão expirou. Entre novamente.'),
  forbidden: (message = 'Você não tem permissão para fazer isso.') => new AppError('FORBIDDEN', message),
  notFound: (message = 'Não encontrado.') => new AppError('NOT_FOUND', message),
  rateLimited: (message = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.') =>
    new AppError('RATE_LIMITED', message),
};
