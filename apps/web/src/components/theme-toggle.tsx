import { useRef, type KeyboardEvent } from 'react';
import { useTheme } from '../hooks/use-theme';
import { cx } from '../lib/class-names';
import type { ThemePreference } from '../lib/theme';
import { Icon, type IconName } from './icon';

interface ThemeOption {
  value: ThemePreference;
  /** Accessible name (full description) and tooltip. */
  label: string;
  /** Visible text on wide screens (hidden on narrow topbars; icons remain). */
  shortLabel: string;
  icon: IconName;
}

export const THEME_TOGGLE_LABEL = '主题模式';

export const THEME_OPTIONS: readonly ThemeOption[] = [
  { value: 'light', label: '浅色模式', shortLabel: '浅色', icon: 'sun' },
  { value: 'dark', label: '深色模式', shortLabel: '深色', icon: 'moon' },
  { value: 'system', label: '跟随系统', shortLabel: '系统', icon: 'monitor' },
];

/**
 * Three-state theme segmented control (topbar, visible on desktop + mobile).
 *
 * Accessibility: native `<button type="button">` elements with `aria-pressed`
 * and `aria-label`, inside a `role="group"` labelled 主题模式. All options are
 * reachable with Tab; Enter/Space select and Arrow/Home/End keys move + select
 * like a radio group, without custom tabindex traps.
 */
export function ThemeToggle() {
  const { preference, setPreference } = useTheme();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function focusOption(index: number): void {
    optionRefs.current[index]?.focus();
  }

  function selectIndex(index: number): void {
    const option = THEME_OPTIONS[index];
    if (!option) {
      return;
    }
    setPreference(option.value);
    focusOption(index);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const option = THEME_OPTIONS[index];
    if (!option) {
      return;
    }
    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % THEME_OPTIONS.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = THEME_OPTIONS.length - 1;
        break;
      case 'Enter':
      case ' ':
        // Native buttons already activate on Enter/Space in browsers; handling
        // explicitly keeps jsdom tests and preventDefault-based environments
        // equally operable (and stops Space from scrolling the page).
        event.preventDefault();
        setPreference(option.value);
        return;
      default:
        return;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      selectIndex(nextIndex);
    }
  }

  return (
    <div className="theme-switch" role="group" aria-label={THEME_TOGGLE_LABEL}>
      <span className="theme-switch-label" aria-hidden="true">
        主题
      </span>
      {THEME_OPTIONS.map((option, index) => {
        const active = option.value === preference;
        return (
          <button
            key={option.value}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
            type="button"
            className={cx('theme-option', active && 'active')}
            aria-label={option.label}
            title={option.label}
            aria-pressed={active}
            onClick={() => {
              setPreference(option.value);
            }}
            onKeyDown={(event) => {
              handleKeyDown(event, index);
            }}
          >
            <Icon name={option.icon} size={15} />
            <span className="theme-option-label">{option.shortLabel}</span>
          </button>
        );
      })}
    </div>
  );
}
