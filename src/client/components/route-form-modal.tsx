import { useState, type FormEvent, type ReactNode } from 'react';
import type { ProxyRouteView } from '@shared/index.js';
import { useCreateRoute, useUpdateRoute } from '../api/proxy';
import { cx } from '../lib/class-names';
import { extractFieldErrors, toApiError, type ApiError } from '../lib/errors';
import {
  MAX_HEADERS,
  MAX_UPSTREAMS,
  emptyRouteFormValues,
  routeToFormValues,
  validateRouteForm,
  type HealthCheckFormValues,
  type RouteFormErrors,
  type RouteFormValues,
} from '../lib/route-form';
import { ApiErrorBanner, Banner } from './banner';
import { Icon } from './icon';
import { Modal } from './modal';
import { Switch } from './switch';
import { Spinner } from './ui';

export interface RouteFormModalProps {
  /** When provided the modal edits this route; otherwise it creates a new one. */
  route: ProxyRouteView | null;
  onClose: () => void;
  onSaved: (route: ProxyRouteView, mode: 'create' | 'edit') => void;
}

function FieldMessage({ id, error, hint }: { id: string; error?: string; hint?: ReactNode }) {
  if (error) {
    return (
      <p id={id} className="field-error" role="alert">
        {error}
      </p>
    );
  }
  if (hint) {
    return (
      <p id={id} className="field-hint">
        {hint}
      </p>
    );
  }
  return null;
}

/**
 * Create / edit proxy route modal. Performs thorough client-side validation
 * (mirroring the shared zod schema), maps server-side validation details back
 * to fields, and surfaces SSRF / conflict errors prominently.
 */
export function RouteFormModal({ route, onClose, onSaved }: RouteFormModalProps) {
  const [values, setValues] = useState<RouteFormValues>(() =>
    route ? routeToFormValues(route) : emptyRouteFormValues(),
  );
  const [errors, setErrors] = useState<RouteFormErrors>({});
  const [submitError, setSubmitError] = useState<ApiError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const createRoute = useCreateRoute();
  const updateRoute = useUpdateRoute();
  const errorCount = Object.keys(errors).length;

  function patch(partial: Partial<RouteFormValues>): void {
    setValues((prev) => ({ ...prev, ...partial }));
  }

  function clearError(key: string): void {
    setErrors((prev) => {
      if (!(key in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSubmitError(null);
  }

  function clearErrorPrefix(prefix: string): void {
    setErrors((prev) => {
      const next: RouteFormErrors = {};
      let changed = false;
      for (const [key, message] of Object.entries(prev)) {
        if (key === prefix || key.startsWith(`${prefix}.`)) {
          changed = true;
        } else {
          next[key] = message;
        }
      }
      return changed ? next : prev;
    });
    setSubmitError(null);
  }

  function updateUpstream(index: number, value: string): void {
    setValues((prev) => ({
      ...prev,
      upstreams: prev.upstreams.map((item, itemIndex) => (itemIndex === index ? value : item)),
    }));
    clearErrorPrefix('upstreams');
  }

  function addUpstream(): void {
    setValues((prev) =>
      prev.upstreams.length >= MAX_UPSTREAMS
        ? prev
        : { ...prev, upstreams: [...prev.upstreams, ''] },
    );
    clearErrorPrefix('upstreams');
  }

  function removeUpstream(index: number): void {
    setValues((prev) => {
      const next = prev.upstreams.filter((_, itemIndex) => itemIndex !== index);
      return { ...prev, upstreams: next.length > 0 ? next : [''] };
    });
    clearErrorPrefix('upstreams');
  }

  function updateHeader(index: number, field: 'name' | 'value', value: string): void {
    setValues((prev) => ({
      ...prev,
      headers: prev.headers.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    }));
    clearErrorPrefix('headers');
  }

  function addHeader(): void {
    setValues((prev) =>
      prev.headers.length >= MAX_HEADERS
        ? prev
        : { ...prev, headers: [...prev.headers, { name: '', value: '' }] },
    );
    clearErrorPrefix('headers');
  }

  function removeHeader(index: number): void {
    setValues((prev) => {
      const next = prev.headers.filter((_, rowIndex) => rowIndex !== index);
      return { ...prev, headers: next.length > 0 ? next : [{ name: '', value: '' }] };
    });
    clearErrorPrefix('headers');
  }

  function updateHealthCheck(partial: Partial<HealthCheckFormValues>): void {
    setValues((prev) => ({ ...prev, healthCheck: { ...prev.healthCheck, ...partial } }));
    clearErrorPrefix('healthCheck');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const result = validateRouteForm(values);
    if (!result.payload) {
      setErrors(result.errors);
      setSubmitError(null);
      return;
    }
    setErrors({});
    setSubmitError(null);
    setSubmitting(true);
    try {
      const saved = route
        ? await updateRoute.mutateAsync({ id: route.id, payload: result.payload })
        : await createRoute.mutateAsync(result.payload);
      onSaved(saved, route ? 'edit' : 'create');
    } catch (caught) {
      const apiError = toApiError(caught);
      setSubmitError(apiError);
      const serverFields = extractFieldErrors(apiError.details);
      const nextErrors: RouteFormErrors = { ...serverFields };
      if (apiError.status === 409 && !nextErrors.name) {
        nextErrors.name = apiError.message;
      }
      if (Object.keys(nextErrors).length > 0) {
        setErrors(nextErrors);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const hc = values.healthCheck;
  const healthDisabled = !hc.enabled;

  return (
    <Modal
      title={route ? '编辑代理路由' : '新建代理路由'}
      subtitle={
        route
          ? `保存后立即热更新网关（${route.name}），无需重启服务。`
          : '保存后立即热生效，无需重启网关；带 * 的为必填项。'
      }
      icon="route"
      size="lg"
      onClose={onClose}
      dismissable={!submitting}
      footer={
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button type="submit" form="route-form" className="btn btn-primary" disabled={submitting}>
            {submitting ? <Spinner size="sm" label="正在保存" /> : <Icon name="check" size={16} />}
            {submitting ? '保存中…' : route ? '保存修改' : '创建路由'}
          </button>
        </>
      }
    >
      <form
        id="route-form"
        className="route-form"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        {submitError ? (
          <ApiErrorBanner
            error={submitError}
            title={
              submitError.code === 'UPSTREAM_NOT_ALLOWED'
                ? '上游地址不被允许（SSRF 防护）'
                : submitError.status === 409
                  ? '路由名称冲突'
                  : submitError.isAuth
                    ? '需要访问令牌'
                    : '保存失败'
            }
          />
        ) : null}
        {errorCount > 0 ? (
          <Banner tone="error" title="请检查表单">
            <p>有 {errorCount} 项内容未通过校验，请查看下方字段提示。</p>
          </Banner>
        ) : null}

        <section className="form-section">
          <div className="form-section-head">
            <h3 className="form-section-title">基本信息</h3>
            <p className="form-section-desc">
              名称用于识别路由；Host 与 Prefix 共同决定匹配规则，Host 路由按主机名匹配并忽略端口。
            </p>
          </div>
          <div className="form-grid form-grid--2">
            <div className="field">
              <label htmlFor="route-name" className="field-label">
                路由名称 <span className="req">*</span>
              </label>
              <input
                id="route-name"
                data-autofocus
                className={cx('input', errors.name && 'input--invalid')}
                value={values.name}
                onChange={(event) => {
                  patch({ name: event.target.value });
                  clearError('name');
                }}
                placeholder="例如 dashboard"
                maxLength={60}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby="route-name-msg"
              />
              <FieldMessage
                id="route-name-msg"
                error={errors.name}
                hint="仅字母、数字、点、下划线和连字符，例如 dashboard 或 docs-api。"
              />
            </div>
            <div className="field">
              <label htmlFor="route-host" className="field-label">
                Host <span className="optional">可选</span>
              </label>
              <input
                id="route-host"
                className={cx('input mono-input', errors.host && 'input--invalid')}
                value={values.host}
                onChange={(event) => {
                  patch({ host: event.target.value });
                  clearError('host');
                }}
                placeholder="例如 dashboard.localhost"
                maxLength={253}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={errors.host ? true : undefined}
                aria-describedby="route-host-msg"
              />
              <FieldMessage
                id="route-host-msg"
                error={errors.host}
                hint="只填主机名，不含协议、端口或路径；访问时端口会被忽略，留空表示匹配任意主机。"
              />
            </div>
            <div className="field">
              <label htmlFor="route-prefix" className="field-label">
                路径前缀 <span className="req">*</span>
              </label>
              <input
                id="route-prefix"
                className={cx('input mono-input', errors.prefix && 'input--invalid')}
                value={values.prefix}
                onChange={(event) => {
                  patch({ prefix: event.target.value });
                  clearError('prefix');
                }}
                placeholder="/ 或 /dashboard"
                maxLength={500}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errors.prefix ? true : undefined}
                aria-describedby="route-prefix-msg"
              />
              <FieldMessage
                id="route-prefix-msg"
                error={errors.prefix}
                hint="以 / 开头，按路径段边界匹配（/api 不会匹配 /apix）；保存时会去掉末尾斜杠。"
              />
            </div>
            <div className="toggle-stack">
              <Switch
                checked={values.enabled}
                onChange={(checked) => {
                  patch({ enabled: checked });
                }}
                label="启用此路由"
                description="关闭后网关跳过该路由，配置仍会保留。"
              />
              <Switch
                checked={values.stripPrefix}
                onChange={(checked) => {
                  patch({ stripPrefix: checked });
                }}
                label="转发时去掉路径前缀"
                description="例如 prefix=/dashboard 时，/dashboard/api/healthz → /api/healthz。"
              />
            </div>
          </div>
        </section>

        <section className="form-section">
          <div className="form-section-head">
            <h3 className="form-section-title">
              上游服务{' '}
              <span className="section-count">
                {values.upstreams.filter((item) => item.trim()).length} / {MAX_UPSTREAMS}
              </span>
            </h3>
            <p className="form-section-desc">
              按顺序轮询；健康检查判定异常且开启剔除时，该节点会被跳过。为防
              SSRF，仅允许回环/私有地址、
              <code>*.localhost</code> 及服务端白名单中的主机，公网地址会被拒绝。
            </p>
          </div>
          <div className="dynamic-list">
            {values.upstreams.map((upstream, index) => {
              const rowError = errors[`upstreams.${index}`];
              return (
                <div className="dynamic-row" key={index}>
                  <span className="dynamic-index" aria-hidden="true">
                    {index + 1}
                  </span>
                  <div className="dynamic-input-wrap">
                    <input
                      className={cx('input mono-input', rowError && 'input--invalid')}
                      value={upstream}
                      onChange={(event) => {
                        updateUpstream(index, event.target.value);
                      }}
                      placeholder="http://127.0.0.1:3000"
                      aria-label={`上游地址 ${index + 1}`}
                      aria-invalid={rowError ? true : undefined}
                      maxLength={2048}
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {rowError ? (
                      <p className="field-error" role="alert">
                        {rowError}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger dynamic-remove"
                    aria-label={`移除上游 ${index + 1}`}
                    title={
                      values.upstreams.length <= 1 ? '至少保留一个 upstream' : '移除该 upstream'
                    }
                    disabled={values.upstreams.length <= 1}
                    onClick={() => {
                      removeUpstream(index);
                    }}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              );
            })}
          </div>
          {errors.upstreams ? (
            <p className="field-error" role="alert">
              {errors.upstreams}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary btn-sm add-row-btn"
            onClick={addUpstream}
            disabled={values.upstreams.length >= MAX_UPSTREAMS}
          >
            <Icon name="plus" size={15} /> 添加 upstream
          </button>
          <p className="field-hint">
            支持 http/https，不能包含账号密码、查询串或锚点；保存时会去掉末尾斜杠。最多{' '}
            {MAX_UPSTREAMS} 个。
          </p>
        </section>

        <section className="form-section">
          <div className="form-section-head">
            <h3 className="form-section-title">
              自定义请求头 <span className="optional">可选</span>
            </h3>
            <p className="form-section-desc">
              转发到上游时附加的请求头；名称保存时统一转为小写。禁止覆盖 Host、Connection 等保留头。
            </p>
          </div>
          <div className="dynamic-list">
            {values.headers.map((header, index) => {
              const nameError = errors[`headers.${index}.name`];
              const valueError = errors[`headers.${index}.value`];
              return (
                <div className="dynamic-row dynamic-row--header" key={index}>
                  <div className="dynamic-input-wrap">
                    <input
                      className={cx('input mono-input', nameError && 'input--invalid')}
                      value={header.name}
                      onChange={(event) => {
                        updateHeader(index, 'name', event.target.value);
                      }}
                      placeholder="请求头名称，例如 X-Forwarded-User"
                      aria-label={`请求头名称 ${index + 1}`}
                      aria-invalid={nameError ? true : undefined}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {nameError ? (
                      <p className="field-error" role="alert">
                        {nameError}
                      </p>
                    ) : null}
                  </div>
                  <div className="dynamic-input-wrap">
                    <input
                      className={cx('input', valueError && 'input--invalid')}
                      value={header.value}
                      onChange={(event) => {
                        updateHeader(index, 'value', event.target.value);
                      }}
                      placeholder="请求头的值"
                      aria-label={`请求头值 ${index + 1}`}
                      aria-invalid={valueError ? true : undefined}
                      autoComplete="off"
                    />
                    {valueError ? (
                      <p className="field-error" role="alert">
                        {valueError}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger dynamic-remove"
                    aria-label={`移除请求头 ${index + 1}`}
                    title="移除该请求头"
                    onClick={() => {
                      removeHeader(index);
                    }}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              );
            })}
          </div>
          {errors.headers ? (
            <p className="field-error" role="alert">
              {errors.headers}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary btn-sm add-row-btn"
            onClick={addHeader}
            disabled={values.headers.length >= MAX_HEADERS}
          >
            <Icon name="plus" size={15} /> 添加请求头
          </button>
        </section>

        <section className="form-section">
          <div className="form-section-head form-section-head--row">
            <div>
              <h3 className="form-section-title">健康检查</h3>
              <p className="form-section-desc">
                定时探活上游节点；连续失败达到阈值标记为异常，恢复后重新纳入轮询。首次检查前状态为「未知」。
              </p>
            </div>
            <Switch
              checked={hc.enabled}
              onChange={(checked) => {
                updateHealthCheck({ enabled: checked });
              }}
              label="启用健康检查"
            />
          </div>
          <div className={cx('health-fields', healthDisabled && 'health-fields--disabled')}>
            <div className="field">
              <label htmlFor="hc-path" className="field-label">
                检查路径
              </label>
              <input
                id="hc-path"
                className={cx('input mono-input', errors['healthCheck.path'] && 'input--invalid')}
                value={hc.path}
                onChange={(event) => {
                  updateHealthCheck({ path: event.target.value });
                }}
                placeholder="/ 或 /api/healthz"
                disabled={healthDisabled}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errors['healthCheck.path'] ? true : undefined}
                aria-describedby="hc-path-msg"
              />
              <FieldMessage
                id="hc-path-msg"
                error={errors['healthCheck.path']}
                hint="追加到 upstream 地址后进行 GET 探测；2xx/3xx 视为健康，其余视为失败；不跟随重定向。"
              />
            </div>
            <div className="form-grid form-grid--2">
              <div className="field">
                <label htmlFor="hc-interval" className="field-label">
                  检查间隔（毫秒）
                </label>
                <input
                  id="hc-interval"
                  type="number"
                  inputMode="numeric"
                  min={1000}
                  max={300000}
                  step={1}
                  className={cx('input', errors['healthCheck.intervalMs'] && 'input--invalid')}
                  value={hc.intervalMs}
                  onChange={(event) => {
                    updateHealthCheck({ intervalMs: event.target.value });
                  }}
                  disabled={healthDisabled}
                  aria-invalid={errors['healthCheck.intervalMs'] ? true : undefined}
                  aria-describedby="hc-interval-msg"
                />
                <FieldMessage
                  id="hc-interval-msg"
                  error={errors['healthCheck.intervalMs']}
                  hint="1000–300000，默认 15000。"
                />
              </div>
              <div className="field">
                <label htmlFor="hc-timeout" className="field-label">
                  超时时间（毫秒）
                </label>
                <input
                  id="hc-timeout"
                  type="number"
                  inputMode="numeric"
                  min={100}
                  max={60000}
                  step={1}
                  className={cx('input', errors['healthCheck.timeoutMs'] && 'input--invalid')}
                  value={hc.timeoutMs}
                  onChange={(event) => {
                    updateHealthCheck({ timeoutMs: event.target.value });
                  }}
                  disabled={healthDisabled}
                  aria-invalid={errors['healthCheck.timeoutMs'] ? true : undefined}
                  aria-describedby="hc-timeout-msg"
                />
                <FieldMessage
                  id="hc-timeout-msg"
                  error={errors['healthCheck.timeoutMs']}
                  hint="100–60000 且必须小于检查间隔，默认 3000。"
                />
              </div>
            </div>
            <div className="form-grid form-grid--2">
              <div className="field">
                <label htmlFor="hc-fail" className="field-label">
                  失败阈值
                </label>
                <input
                  id="hc-fail"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={20}
                  step={1}
                  className={cx('input', errors['healthCheck.failThreshold'] && 'input--invalid')}
                  value={hc.failThreshold}
                  onChange={(event) => {
                    updateHealthCheck({ failThreshold: event.target.value });
                  }}
                  disabled={healthDisabled}
                  aria-invalid={errors['healthCheck.failThreshold'] ? true : undefined}
                  aria-describedby="hc-fail-msg"
                />
                <FieldMessage
                  id="hc-fail-msg"
                  error={errors['healthCheck.failThreshold']}
                  hint="连续失败多少次后标记为异常，1–20，默认 3。"
                />
              </div>
              <div className="field">
                <label htmlFor="hc-recover" className="field-label">
                  恢复阈值
                </label>
                <input
                  id="hc-recover"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={20}
                  step={1}
                  className={cx(
                    'input',
                    errors['healthCheck.recoverThreshold'] && 'input--invalid',
                  )}
                  value={hc.recoverThreshold}
                  onChange={(event) => {
                    updateHealthCheck({ recoverThreshold: event.target.value });
                  }}
                  disabled={healthDisabled}
                  aria-invalid={errors['healthCheck.recoverThreshold'] ? true : undefined}
                  aria-describedby="hc-recover-msg"
                />
                <FieldMessage
                  id="hc-recover-msg"
                  error={errors['healthCheck.recoverThreshold']}
                  hint="异常后连续成功多少次恢复健康，1–20，默认 2。"
                />
              </div>
            </div>
            <Switch
              checked={hc.removeUnhealthy}
              onChange={(checked) => {
                updateHealthCheck({ removeUnhealthy: checked });
              }}
              label="自动剔除不健康节点"
              description="开启后，判定为异常的 upstream 不参与轮询；全部异常时网关返回 503。"
              disabled={healthDisabled}
            />
            {healthDisabled ? (
              <p className="health-off-hint">
                <Icon name="info" size={15} /> 健康检查已关闭：所有 upstream
                始终参与轮询，不会自动剔除；保存时将使用默认检查参数。
              </p>
            ) : null}
          </div>
        </section>
      </form>
    </Modal>
  );
}
