import { useCopy } from '../hooks/use-copy';
import { cx } from '../lib/class-names';
import { Icon } from './icon';

export interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  iconOnly?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  iconOnly = false,
  className,
  ariaLabel,
}: CopyButtonProps) {
  const { copied, copy } = useCopy();
  return (
    <button
      type="button"
      className={cx(
        'btn btn-ghost btn-sm copy-btn',
        copied && 'copy-btn--done',
        iconOnly && 'copy-btn--icon',
        className,
      )}
      onClick={() => {
        copy(text);
      }}
      aria-label={ariaLabel ?? (copied ? copiedLabel : label)}
      title={copied ? copiedLabel : label}
    >
      <Icon name={copied ? 'check' : 'copy'} size={15} />
      {iconOnly ? null : <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}
