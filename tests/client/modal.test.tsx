import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from '@client/components/modal';

function LockableModalHarness() {
  const [locked, setLocked] = useState(false);
  return (
    <>
      <button type="button">页面按钮</button>
      <Modal title="测试弹窗" onClose={() => undefined} dismissable={!locked}>
        <button
          type="button"
          onClick={() => {
            setLocked(true);
          }}
        >
          锁定弹窗
        </button>
      </Modal>
    </>
  );
}

describe('Modal', () => {
  it('keeps focus inside and body scroll locked when dismissable changes while busy', () => {
    vi.useFakeTimers();
    const { unmount } = render(<LockableModalHarness />);
    const pageButton = screen.getByRole('button', { name: '页面按钮' });
    pageButton.focus();
    expect(document.activeElement).toBe(pageButton);

    act(() => {
      vi.advanceTimersByTime(50);
    });
    const dialog = screen.getByRole('dialog');
    const insideBefore = document.activeElement;
    expect(dialog.contains(insideBefore)).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: '锁定弹窗' }));

    expect(document.body.style.overflow).toBe('hidden');
    expect(document.activeElement).toBe(insideBefore);
    expect(dialog.contains(document.activeElement)).toBe(true);

    unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
