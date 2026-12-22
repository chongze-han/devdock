import { useState, type FormEvent } from 'react';
import { setStoredApiToken } from '../lib/api';
import { cx } from '../lib/class-names';
import { Icon } from './icon';
import { Modal } from './modal';

export interface TokenDialogProps {
  initialToken: string;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Optional API token editor. Tokens live only in this browser's localStorage
 * (`sciwork.apiToken`) and are sent as `x-api-token` on same-origin API calls.
 */
export function TokenDialog({ initialToken, onClose, onSaved }: TokenDialogProps) {
  const [value, setValue] = useState(initialToken);
  const [visible, setVisible] = useState(false);
  const isConfigured = initialToken !== '';

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setStoredApiToken(value);
    onSaved();
  }

  function handleClear(): void {
    setStoredApiToken(null);
    onSaved();
  }

  return (
    <Modal
      title="API 访问令牌"
      subtitle="配置后，管理台请求会携带 x-api-token 请求头"
      icon="key"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost btn-danger-ghost modal-foot-left"
            onClick={handleClear}
            disabled={!isConfigured && value.trim() === ''}
          >
            清除令牌
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" form="token-form" className="btn btn-primary">
            <Icon name="check" size={16} /> 保存
          </button>
        </>
      }
    >
      <form id="token-form" className="token-form" onSubmit={handleSubmit}>
        <p className="token-note">
          默认仅本机回环访问时无需令牌。当服务端配置了 <code>server.apiToken</code>{' '}
          时，请在这里填写相同的令牌。
        </p>
        <div className="field">
          <label htmlFor="api-token-input" className="field-label">
            访问令牌
          </label>
          <div className="token-input-wrap">
            <input
              id="api-token-input"
              data-autofocus
              type={visible ? 'text' : 'password'}
              className="input"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
              }}
              placeholder="粘贴 apiToken（留空保存即清除）"
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="icon-btn token-visibility"
              aria-label={visible ? '隐藏令牌' : '显示令牌'}
              title={visible ? '隐藏令牌' : '显示令牌'}
              onClick={() => {
                setVisible((prev) => !prev);
              }}
            >
              <Icon name={visible ? 'eye-off' : 'eye'} size={17} />
            </button>
          </div>
          <p className="field-hint">
            仅保存在当前浏览器的 localStorage（键名 <code>sciwork.apiToken</code>
            ），不会写入配置文件，也不会发送到第三方。
          </p>
        </div>
        <div className="token-status">
          <span
            className={cx('status-dot', isConfigured ? 'status-dot--ok' : 'status-dot--idle')}
          />
          {isConfigured ? '当前浏览器已保存令牌' : '当前浏览器尚未保存令牌'}
        </div>
      </form>
    </Modal>
  );
}
