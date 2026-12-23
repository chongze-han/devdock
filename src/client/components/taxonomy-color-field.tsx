import { cx } from '../lib/class-names';

export interface TaxonomyColorFieldProps {
  /** Unique prefix for checkbox/input ids. */
  idPrefix: string;
  /** Accessible label prefix, e.g. “分类颜色” or “标签颜色”. */
  label?: string;
  enabled: boolean;
  color: string;
  onEnabledChange: (enabled: boolean) => void;
  onColorChange: (color: string) => void;
  disabled?: boolean;
  className?: string;
}

/** Optional #RRGGBB colour control shared by category and tag forms. */
export function TaxonomyColorField({
  idPrefix,
  label = '颜色',
  enabled,
  color,
  onEnabledChange,
  onColorChange,
  disabled = false,
  className,
}: TaxonomyColorFieldProps) {
  const checkboxId = `${idPrefix}-color-enabled`;
  const inputId = `${idPrefix}-color-value`;
  return (
    <div className={cx('field', 'taxonomy-color-field', className)}>
      <span className="field-label">
        {label} <span className="optional">可选</span>
      </span>
      <div className="taxonomy-color-controls">
        <label className="taxonomy-color-toggle" htmlFor={checkboxId}>
          <input
            id={checkboxId}
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(event) => {
              onEnabledChange(event.target.checked);
            }}
          />
          <span>设置{label}</span>
        </label>
        {enabled ? (
          <>
            <input
              id={inputId}
              type="color"
              className="taxonomy-color-input"
              aria-label={`${label}选择器`}
              value={color}
              disabled={disabled}
              onChange={(event) => {
                onColorChange(event.target.value);
              }}
            />
            <code className="taxonomy-color-value">{color}</code>
          </>
        ) : (
          <span className="field-hint">未设置（使用默认样式）</span>
        )}
      </div>
    </div>
  );
}
