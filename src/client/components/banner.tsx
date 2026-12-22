import type { ReactNode } from 'react';
import { requestOpenTokenDialog } from '../lib/api';
import { cx } from '../lib/class-names';
import { ApiError, getErrorMessage, getErrorHint } from '../lib/errors';
import { Icon, type IconName } from './icon';

export type BannerTone = 'info' | 'success' | 'warning' | 'error';

const BANNER_ICONS: Record<BannerTone, IconName> = {
  info: 'info',
  success: 'check-circle',
  warning: 'alert',
  error: 'alert',
};

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  onClose?: () => void;
  action?: ReactNode;
  className?: string;
}

export function Banner({
  tone = 'info',
  title,
  children,
  onClose,
  action,
  className,
}: BannerProps) {
  return (
    <div
      className={cx('banner', `banner--${tone}`, className)}
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
    >
      <span className="banner-icon">
        <Icon name={BANNER_ICONS[tone]} size={18} />
      </span>
      <div className="banner-body">
        {title ? <div className="banner-title">{title}</div> : null}
        {children ? <div className="banner-text">{children}</div> : null}
      </div>
      {action ? <div className="banner-action">{action}</div> : null}
      {onClose ? (
        <button
          type="button"
          className="icon-btn banner-close"
          aria-label="关闭提示"
          onClick={onClose}
        >
          <Icon name="x" size={16} />
        </button>
      ) : null}
    </div>
  );
}

export interface ApiErrorBannerProps {
  error: unknown;
  title?: string;
  onClose?: () => void;
}

/** Error banner that surfaces server message, optional hint, code and request id. */
export function ApiErrorBanner({ error, title, onClose }: ApiErrorBannerProps) {
  const apiError = error instanceof ApiError ? error : null;
  const hint = apiError ? getErrorHint(apiError.details) : null;
  const auth = apiError?.isAuth ?? false;
  return (
    <Banner
      tone="error"
      title={title ?? (auth ? '需要访问令牌' : '操作失败')}
      onClose={onClose}
      action={
        auth ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              requestOpenTokenDialog();
            }}
          >
            <Icon name="key" size={15} /> 配置令牌
          </button>
        ) : undefined
      }
    >
      <p>{getErrorMessage(error)}</p>
      {hint ? <p className="banner-hint">{hint}</p> : null}
      {apiError && apiError.code !== 'NETWORK_ERROR' ? (
        <p className="banner-meta">
          错误码：{apiError.code}
          {apiError.requestId ? ` · 请求 ID：${apiError.requestId}` : ''}
        </p>
      ) : null}
    </Banner>
  );
}
