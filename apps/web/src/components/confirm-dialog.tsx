import { useState, type ReactNode } from 'react';
import { cx } from '../lib/class-names';
import { getErrorHint, toApiError, type ApiError } from '../lib/errors';
import { Banner } from './banner';
import { Icon, type IconName } from './icon';
import { Modal } from './modal';
import { Spinner } from './ui';

export interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  icon?: IconName;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/**
 * Confirmation modal that owns pending/error state. `onConfirm` should reject
 * on failure (the dialog stays open and displays the API error); on success it
 * is expected to close the dialog via the parent's state.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  tone = 'primary',
  icon = 'alert',
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const hint = error ? getErrorHint(error.details) : null;

  async function handleConfirm(): Promise<void> {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      icon={icon}
      onClose={onClose}
      dismissable={!busy}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={cx('btn', tone === 'danger' ? 'btn-danger' : 'btn-primary')}
            onClick={() => {
              void handleConfirm();
            }}
            disabled={busy}
          >
            {busy ? (
              <Spinner size="sm" />
            ) : (
              <Icon name={tone === 'danger' ? 'trash' : 'check'} size={16} />
            )}
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-body">
        <div className="confirm-text">{description}</div>
        {error ? (
          <Banner tone="error" title="操作失败">
            <p>{error.message}</p>
            {hint ? <p className="banner-hint">{hint}</p> : null}
            {error.code !== 'NETWORK_ERROR' ? (
              <p className="banner-meta">
                错误码：{error.code}
                {error.requestId ? ` · 请求 ID：${error.requestId}` : ''}
              </p>
            ) : null}
          </Banner>
        ) : null}
      </div>
    </Modal>
  );
}
