import { CSRF_HEADER, CSRF_HEADER_VALUE, type ApiErrorBody, type ApiErrorCode } from '@zelo/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Cliente HTTP da API. Envia cookies e o cabeçalho anti-CSRF; converte erros em ApiError. */
export async function api<T = void>(method: Method, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(method !== 'GET' && { [CSRF_HEADER]: CSRF_HEADER_VALUE }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'INTERNAL_ERROR', 'Sem conexão com o servidor. Verifique sua internet e tente de novo.');
  }

  if (res.status === 204) return undefined as T;

  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'INTERNAL_ERROR',
      err?.message ?? 'Algo deu errado. Tente de novo em instantes.',
      err?.fields,
    );
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Algo deu errado. Tente de novo em instantes.';
}
