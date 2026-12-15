/** Formato único de erro devolvido pela API. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Erros por campo, quando a falha é de validação. */
    fields?: Record<string, string>;
  };
}

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INVALID_TOKEN'
  | 'INVALID_CREDENTIALS'
  | 'INTERNAL_ERROR';

/** Cabeçalho exigido em toda requisição que altera dados (proteção contra CSRF). */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'zelo';
