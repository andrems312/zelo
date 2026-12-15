import { useState, type ChangeEvent, type FormEvent } from 'react';
import type { z } from 'zod';
import { ApiError, errorMessage } from './api';

type Values = Record<string, unknown>;

/**
 * Formulário controlado com validação pelo mesmo esquema Zod usado na API.
 * Erros da API por campo aparecem no campo; os demais, no topo do formulário.
 */
export function useForm<S extends z.ZodType<unknown, Values>>(opts: {
  schema: S;
  initial: z.input<S>;
  onSubmit: (data: z.output<S>) => Promise<void> | void;
}) {
  const [values, setValues] = useState<z.input<S>>(opts.initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function setValue<K extends keyof z.input<S> & string>(name: K, value: z.input<S>[K]) {
    setValues((v) => ({ ...v, [name]: value }));
    // Ao corrigir um campo, o erro dele some na hora.
    setErrors((e) => {
      if (!e[name]) return e;
      const { [name]: _removed, ...rest } = e;
      return rest;
    });
  }

  /** Liga um input de texto ao formulário. */
  function field<K extends keyof z.input<S> & string>(name: K) {
    return {
      name,
      value: (values[name] as string | undefined) ?? '',
      error: errors[name],
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
        setValue(name, e.target.value as z.input<S>[K]),
    };
  }

  /** Liga um checkbox ao formulário. */
  function checkbox<K extends keyof z.input<S> & string>(name: K) {
    return {
      name,
      checked: Boolean(values[name]),
      error: errors[name],
      onChange: (e: ChangeEvent<HTMLInputElement>) => setValue(name, e.target.checked as z.input<S>[K]),
    };
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const parsed = opts.schema.safeParse(values);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '_');
        next[key] ??= issue.message;
      }
      setErrors(next);
      focusFirstError(e.currentTarget as HTMLFormElement, next);
      return;
    }

    setErrors({});
    setSubmitting(true);
    try {
      await opts.onSubmit(parsed.data);
    } catch (err) {
      if (err instanceof ApiError && err.fields && Object.keys(err.fields).length > 0) {
        setErrors(err.fields);
        focusFirstError(e.currentTarget as HTMLFormElement, err.fields);
      } else {
        setFormError(errorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function reset(next: z.input<S> = opts.initial) {
    setValues(next);
    setErrors({});
    setFormError(null);
  }

  return { values, setValue, field, checkbox, errors, formError, submitting, handleSubmit, reset };
}

function focusFirstError(form: HTMLFormElement | null, errs: Record<string, string>) {
  if (!form) return;
  const first = Object.keys(errs)[0];
  if (!first) return;
  requestAnimationFrame(() => {
    const el = form.querySelector<HTMLInputElement>(`[name="${CSS.escape(first)}"]`);
    el?.focus();
  });
}
