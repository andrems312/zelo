import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Largura no computador. No celular o diálogo ocupa a tela toda de largura. */
  size?: 'md' | 'lg';
}

/**
 * Nossos diálogos abrem por estado, sem um <Trigger> do Radix, então ele não sabe para onde
 * devolver o foco ao fechar (ia para o <body>, e quem usa teclado ou leitor de tela se perdia).
 * Guarda o elemento focado no momento em que o diálogo abre e o foca de novo ao fechar.
 */
export function useReturnFocus(open: boolean) {
  const returnFocus = useRef<HTMLElement | null>(null);
  if (open && !returnFocus.current && typeof document !== 'undefined') {
    returnFocus.current = document.activeElement as HTMLElement | null;
  }
  return (event: Event) => {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target && target !== document.body && target.isConnected) {
      event.preventDefault();
      target.focus({ preventScroll: true });
    }
  };
}

/** Diálogo modal acessível (foco preso, Esc fecha, leitor de tela anuncia o título). */
export function Dialog({ open, onOpenChange, title, description, children, footer, size = 'md' }: DialogProps) {
  const onCloseAutoFocus = useReturnFocus(open);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-stone-950/40 backdrop-blur-[2px]" />
        <RadixDialog.Content
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] animate-slide-up overflow-y-auto rounded-t-2xl bg-white p-5 shadow-pop focus:outline-none sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6',
            size === 'lg' ? 'sm:max-w-xl' : 'sm:max-w-md',
          )}
          {...(!description && { 'aria-describedby': undefined })}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <RadixDialog.Title className="text-lg font-semibold text-stone-900">{title}</RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="mt-1 text-sm leading-relaxed text-stone-600">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close
              className="-m-1 rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              aria-label="Fechar"
            >
              <X className="size-5" />
            </RadixDialog.Close>
          </div>
          {children}
          {footer && <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
