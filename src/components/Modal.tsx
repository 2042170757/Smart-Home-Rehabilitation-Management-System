import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}

export function Modal({ open, title, description, onClose, children, footer, widthClass = 'max-w-lg' }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        className={`relative w-full ${widthClass} max-h-[90vh] overflow-y-auto rounded-2xl border border-white/80 bg-white shadow-2xl`}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-3">
          <div>
            <h2 id="modal-title" className="text-lg font-bold text-[var(--text-primary)]">
              {title}
            </h2>
            {description && <p className="mt-1 text-sm text-[var(--text-secondary)] leading-relaxed">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] shrink-0"
          >
            <X size={18} />
          </button>
        </div>
        <div className="px-6 pb-5">{children}</div>
        {footer && <div className="px-6 py-4 border-t border-[var(--border-light)] flex items-center justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

export default Modal;
