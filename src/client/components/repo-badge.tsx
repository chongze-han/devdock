import type { DocRepoProvider } from '@shared/index.js';
import { cx } from '../lib/class-names';
import { providerLabel } from '../lib/repos';
import { Icon } from './icon';

/** Provider pill (GitHub / Gitea) used on repository cards and document rows. */
export function ProviderBadge({
  provider,
  className,
}: {
  provider: DocRepoProvider;
  className?: string;
}) {
  return (
    <span className={cx('provider-badge', `provider-badge--${provider}`, className)}>
      <Icon name="git" size={12} />
      {providerLabel(provider)}
    </span>
  );
}

/**
 * Repository chip used on document-level search results: repository title plus
 * an optional provider label (when the repository list is available).
 */
export function RepoBadge({
  title,
  provider,
  name,
}: {
  title: string;
  provider?: DocRepoProvider;
  name?: string;
}) {
  return (
    <span className="repo-badge" title={name ? `仓库 ${name}` : undefined}>
      <Icon name="layers" size={12} />
      <span className="repo-badge-title">{title}</span>
      {provider ? <span className="repo-badge-provider">{providerLabel(provider)}</span> : null}
    </span>
  );
}
