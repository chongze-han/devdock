import type { ReactNode } from 'react';
import type { DocCategory } from '@shared/index.js';
import { requestOpenTokenDialog } from '../lib/api';
import { CATEGORY_LABELS } from '../lib/categories';
import { cx } from '../lib/class-names';
import { ApiError, getErrorMessage, getErrorHint } from '../lib/errors';
import { Icon, type IconName } from './icon';

export type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue' | 'teal' | 'purple';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}

export function Spinner({ size = 'md', label = '加载中' }: SpinnerProps) {
  return (
    <span
      className={cx('spinner', size !== 'md' && `spinner--${size}`)}
      role="status"
      aria-label={label}
    />
  );
}

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: number;
  className?: string;
}

export function Skeleton({ width = '100%', height = 14, radius = 6, className }: SkeletonProps) {
  return (
    <span
      className={cx('skeleton', className)}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

export interface BadgeProps {
  tone?: Tone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function Badge({ tone = 'slate', dot = false, children, className }: BadgeProps) {
  return (
    <span className={cx('badge', `badge--${tone}`, className)}>
      {dot ? <span className="badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function CategoryBadge({ category }: { category: DocCategory }) {
  return (
    <span className={cx('badge', 'badge--cat', `badge--${category}`)}>
      <span className="badge-dot" aria-hidden="true" />
      {CATEGORY_LABELS[category]}
    </span>
  );
}

export interface EmptyStateProps {
  icon?: IconName;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon = 'docs', title, description, action }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon name={icon} size={28} />
      </div>
      <h3 className="state-title">{title}</h3>
      {description ? <p className="state-text">{description}</p> : null}
      {action ? <div className="state-actions">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  compact?: boolean;
}

export function ErrorState({ error, onRetry, title, compact = false }: ErrorStateProps) {
  const apiError = error instanceof ApiError ? error : null;
  const hint = apiError ? getErrorHint(apiError.details) : null;
  const auth = apiError?.isAuth ?? false;
  return (
    <div className={cx('error-state', compact && 'error-state--compact')} role="alert">
      <div className="state-icon state-icon--danger">
        <Icon name={auth ? 'key' : 'alert'} size={compact ? 20 : 26} />
      </div>
      <div className="state-body">
        <h3 className="state-title">{title ?? (auth ? '需要访问令牌' : '加载失败')}</h3>
        <p className="state-text">{getErrorMessage(error)}</p>
        {hint ? <p className="state-hint">{hint}</p> : null}
        {apiError && apiError.code !== 'NETWORK_ERROR' ? (
          <p className="state-code">
            错误码：{apiError.code}
            {apiError.requestId ? ` · 请求 ID：${apiError.requestId}` : ''}
          </p>
        ) : null}
        {auth || onRetry ? (
          <div className="state-actions">
            {auth ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  requestOpenTokenDialog();
                }}
              >
                <Icon name="key" size={15} /> 配置 API 令牌
              </button>
            ) : null}
            {onRetry ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
                <Icon name="refresh" size={15} /> 重试
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
