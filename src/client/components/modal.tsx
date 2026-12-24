import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/class-names';
import { Icon, type IconName } from './icon';

export interface ModalProps {
  title: string;
  subtitle?: ReactNode;
  icon?: IconName;
  size?: 'md' | 'lg';
  onClose: () => void;
  dismissable?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Accessible modal dialog rendered in a portal. Mount it conditionally
 * (`{open && <Modal …/>}`); it handles Escape, backdrop click, body scroll
 * locking, initial focus, a simple focus loop and focus restoration.
 */
export function Modal({
  title,
  subtitle,
  icon,
  size = 'md',
  onClose,
  dismissable = true,
  children,
  footer,
}: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const dismissableRef = useRef(dismissable);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    dismissableRef.current = dismissable;
  }, [dismissable]);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }
      const preferred = dialog.querySelector<HTMLElement>('[data-autofocus]');
      const fallback = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (preferred ?? fallback)?.focus();
    }, 30);

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && dismissableRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null || element === document.activeElement,
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, []);

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissable) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className={cx('modal', size === 'lg' && 'modal--lg')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-head">
          <div className="modal-head-main">
            {icon ? (
              <span className="modal-icon">
                <Icon name={icon} size={20} />
              </span>
            ) : null}
            <div className="modal-heading">
              <h2 id={titleId} className="modal-title">
                {title}
              </h2>
              {subtitle ? <p className="modal-sub">{subtitle}</p> : null}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn modal-close"
            aria-label="关闭对话框"
            onClick={onClose}
            disabled={!dismissable}
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
