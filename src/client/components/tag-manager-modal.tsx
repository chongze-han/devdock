import { useMemo, useState, type FormEvent } from 'react';
import type {
  RepoTagCreateInput,
  RepoTagUpdateInput,
  RepoTagView,
  TaxonomyEvent,
} from '@shared/index.js';
import { LIMITS } from '@shared/index.js';
import {
  useCreateRepoTag,
  useDeleteRepoTag,
  useDiscoveredRepoTags,
  useImportRepoTags,
  useRepoTags,
  useRestoreRepoTag,
  useTaxonomyHistory,
  useUpdateRepoTag,
} from '../api/docs';
import { cx } from '../lib/class-names';
import { ApiError, toApiError } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';
import { categoryColorStyle, DEFAULT_TAXONOMY_COLOR, validateTaxonomyName } from '../lib/taxonomy';
import { ApiErrorBanner } from './banner';
import { Icon } from './icon';
import { Modal } from './modal';
import { TaxonomyColorField } from './taxonomy-color-field';
import { ErrorState, Spinner } from './ui';

export interface TagManagerModalProps {
  repoName: string;
  repoTitle?: string;
  onClose: () => void;
}

type TagRowStatus = 'active' | 'deleted' | 'unknown';

interface TagRow {
  slug: string;
  name: string;
  color: string | null;
  docCount: number;
  status: TagRowStatus;
  tag: RepoTagView | null;
}

function HistoryList({ events }: { events: TaxonomyEvent[] }) {
  if (events.length === 0) {
    return <p className="taxonomy-empty">暂无标签/分类相关历史记录。</p>;
  }
  return (
    <ul className="taxonomy-history-list" aria-label="操作历史">
      {events.map((event) => (
        <li key={event.id} className="taxonomy-history-item">
          <div className="taxonomy-history-head">
            <code className="taxonomy-history-action">{event.action}</code>
            <span className="taxonomy-history-time">{formatDateTime(event.createdAt)}</span>
          </div>
          <p className="taxonomy-history-summary">{event.summary}</p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Per-repository tag manager: lists every tag found in repository documents
 * together with defined tags (active and hidden tombstones). Checking a row
 * shows the tag in document tags and repository filters (importing unknown
 * raw tags or restoring tombstones); unchecking hides it (soft delete). Colors
 * can be edited inline for shown tags, names can be renamed and new tags created.
 */
export function TagManagerModal({ repoName, repoTitle, onClose }: TagManagerModalProps) {
  const tagsQuery = useRepoTags(repoName, true);
  const discoveredQuery = useDiscoveredRepoTags(repoName);
  const historyQuery = useTaxonomyHistory(repoName, 50);
  const createTag = useCreateRepoTag();
  const updateTag = useUpdateRepoTag();
  const deleteTag = useDeleteRepoTag();
  const restoreTag = useRestoreRepoTag();
  const importTags = useImportRepoTags();

  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createColorEnabled, setCreateColorEnabled] = useState(false);
  const [createColor, setCreateColor] = useState(DEFAULT_TAXONOMY_COLOR);
  const [createFieldError, setCreateFieldError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editFieldError, setEditFieldError] = useState<string | null>(null);

  const rows = useMemo<TagRow[]>(() => {
    const bySlug = new Map<string, TagRow>();
    for (const tag of tagsQuery.data?.items ?? []) {
      bySlug.set(tag.slug.toLowerCase(), {
        slug: tag.slug,
        name: tag.name,
        color: tag.color,
        docCount: tag.docCount,
        status: tag.deletedAt === null ? 'active' : 'deleted',
        tag,
      });
    }
    for (const item of discoveredQuery.data?.unknown ?? []) {
      const key = item.slug.toLowerCase();
      if (!bySlug.has(key)) {
        bySlug.set(key, {
          slug: item.slug,
          name: item.name,
          color: null,
          docCount: item.docCount,
          status: 'unknown',
          tag: null,
        });
      }
    }
    return [...bySlug.values()].sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') {
        return -1;
      }
      if (a.status !== 'active' && b.status === 'active') {
        return 1;
      }
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
  }, [tagsQuery.data, discoveredQuery.data]);
  const activeCount = rows.filter((row) => row.status === 'active').length;
  const loading = tagsQuery.isPending || discoveredQuery.isPending;
  const refreshing = tagsQuery.isFetching || discoveredQuery.isFetching;

  async function runTask<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (busy) {
      return undefined;
    }
    setError(null);
    setBusy(true);
    try {
      return await task();
    } catch (caught) {
      setError(toApiError(caught));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    const nameError = validateTaxonomyName(createName, LIMITS.taxonomyNameMax, '标签名称');
    if (nameError) {
      setCreateFieldError(nameError);
      return;
    }
    setCreateFieldError(null);
    const input: RepoTagCreateInput = { name: createName.trim() };
    if (createColorEnabled) {
      input.color = createColor;
    }
    const result = await runTask(() => createTag.mutateAsync({ repo: repoName, input }));
    if (result) {
      setCreateName('');
      setCreateColorEnabled(false);
      setCreateColor(DEFAULT_TAXONOMY_COLOR);
    }
  }

  function startEdit(tag: RepoTagView): void {
    setError(null);
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditFieldError(null);
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditFieldError(null);
  }

  async function handleRename(event: FormEvent<HTMLFormElement>, tag: RepoTagView): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    const nameError = validateTaxonomyName(editName, LIMITS.taxonomyNameMax, '标签名称');
    if (nameError) {
      setEditFieldError(nameError);
      return;
    }
    setEditFieldError(null);
    const nextName = editName.trim();
    if (nextName === tag.name) {
      setEditingId(null);
      return;
    }
    const input: RepoTagUpdateInput = { name: nextName };
    const result = await runTask(() =>
      updateTag.mutateAsync({ repo: repoName, id: tag.id, input }),
    );
    if (result) {
      setEditingId(null);
    }
  }

  async function handleToggleDisplay(row: TagRow): Promise<void> {
    if (busy) {
      return;
    }
    const tag = row.tag;
    if (row.status === 'active' && tag !== null) {
      await runTask(() => deleteTag.mutateAsync({ repo: repoName, id: tag.id }));
      return;
    }
    if (row.status === 'deleted' && tag !== null) {
      await runTask(() => restoreTag.mutateAsync({ repo: repoName, id: tag.id }));
      return;
    }
    if (row.status === 'unknown') {
      const result = await runTask(() =>
        importTags.mutateAsync({ repo: repoName, names: [row.name] }),
      );
      const skipped = result?.skipped[0];
      if (skipped !== undefined) {
        setError(
          new ApiError({
            status: 400,
            code: 'TAG_IMPORT_SKIPPED',
            message: `无法显示标签「${skipped.name}」：${skipped.reason}`,
          }),
        );
      }
    }
  }

  async function handleColorChange(row: TagRow, color: string): Promise<void> {
    const tag = row.tag;
    if (busy || row.status !== 'active' || tag === null || row.color === color) {
      return;
    }
    await runTask(() => updateTag.mutateAsync({ repo: repoName, id: tag.id, input: { color } }));
  }

  function reloadTags(): void {
    void Promise.all([tagsQuery.refetch(), discoveredQuery.refetch()]);
  }

  return (
    <Modal
      title="管理仓库标签"
      subtitle={`勾选要在文档与筛选中显示的标签，并可修改颜色；${repoTitle ? `仓库「${repoTitle}」` : repoName} 的文档标签只保留已显示的标签。`}
      icon="tag"
      size="lg"
      onClose={onClose}
      dismissable={!busy}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          关闭
        </button>
      }
    >
      <div className="taxonomy-manager">
        {error ? (
          <ApiErrorBanner
            error={error}
            title="标签操作失败"
            onClose={() => {
              setError(null);
            }}
          />
        ) : null}

        <section className="taxonomy-section" aria-label="仓库标签">
          <div className="taxonomy-section-head taxonomy-section-head--row">
            <div>
              <h3 className="taxonomy-section-title">仓库标签</h3>
              <p className="taxonomy-section-desc">
                列出仓库文档中出现的全部标签以及已定义的标签。勾选「显示」后标签会出现在文档与仓库筛选中；取消勾选会隐藏标签（不修改文档
                frontmatter，可随时重新勾选恢复）。显示中的标签可直接修改颜色。
              </p>
            </div>
            <div className="taxonomy-row-actions">
              <span className="taxonomy-row-meta">
                已显示 {formatNumber(activeCount)} / 共 {formatNumber(rows.length)}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={reloadTags}
                disabled={busy || refreshing}
              >
                {refreshing ? (
                  <Spinner size="sm" label="正在刷新标签" />
                ) : (
                  <Icon name="refresh" size={14} />
                )}
                刷新
              </button>
            </div>
          </div>
          {loading ? (
            <div className="taxonomy-state" role="status">
              <Spinner size="sm" label="正在加载仓库标签" /> 正在加载仓库标签…
            </div>
          ) : tagsQuery.isError ? (
            <ErrorState
              error={tagsQuery.error}
              title="标签列表加载失败"
              compact
              onRetry={() => {
                void tagsQuery.refetch();
              }}
            />
          ) : rows.length === 0 ? (
            <p className="taxonomy-empty">仓库文档里还没有标签；可在下方新建标签。</p>
          ) : (
            <ul className="taxonomy-list">
              {rows.map((row) => {
                const tag = row.tag;
                const editing = tag !== null && editingId === tag.id;
                const statusLabel =
                  row.status === 'deleted'
                    ? ' · 已隐藏'
                    : row.status === 'unknown'
                      ? ' · 未显示'
                      : '';
                return (
                  <li
                    key={row.slug}
                    className={cx(
                      'taxonomy-row',
                      row.status !== 'active' && 'taxonomy-row--deleted',
                    )}
                  >
                    {editing && tag !== null ? (
                      <form
                        className="taxonomy-edit-form"
                        noValidate
                        onSubmit={(event) => {
                          void handleRename(event, tag);
                        }}
                      >
                        <div className="field">
                          <label htmlFor={`tag-edit-name-${tag.id}`} className="field-label">
                            重命名标签 <span className="req">*</span>
                          </label>
                          <input
                            id={`tag-edit-name-${tag.id}`}
                            className={cx('input', editFieldError && 'input--invalid')}
                            value={editName}
                            maxLength={LIMITS.taxonomyNameMax}
                            onChange={(event) => {
                              setEditName(event.target.value);
                              setEditFieldError(null);
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-invalid={editFieldError ? true : undefined}
                            aria-describedby={`tag-edit-name-msg-${tag.id}`}
                            disabled={busy}
                          />
                          {editFieldError ? (
                            <p
                              id={`tag-edit-name-msg-${tag.id}`}
                              className="field-error"
                              role="alert"
                            >
                              {editFieldError}
                            </p>
                          ) : (
                            <p id={`tag-edit-name-msg-${tag.id}`} className="field-hint">
                              改名后原 frontmatter
                              需匹配新名称，旧名将不再命中文档（不区分大小写）。
                            </p>
                          )}
                        </div>
                        <div className="taxonomy-row-actions">
                          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                            <Icon name="check" size={14} /> 保存
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={cancelEdit}
                            disabled={busy}
                          >
                            取消
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="taxonomy-row-main">
                        <label className="taxonomy-tag-toggle">
                          <input
                            type="checkbox"
                            checked={row.status === 'active'}
                            onChange={() => {
                              void handleToggleDisplay(row);
                            }}
                            disabled={busy}
                            aria-label={`显示标签 ${row.name}`}
                          />
                          <span className="taxonomy-row-identity">
                            <span
                              className="taxonomy-color-dot"
                              style={categoryColorStyle(row.color)}
                              aria-hidden="true"
                            />
                            <span className="taxonomy-row-name">#{row.name}</span>
                            <code className="taxonomy-row-slug">{row.slug}</code>
                          </span>
                        </label>
                        <span className="taxonomy-row-meta">
                          {formatNumber(row.docCount)} 篇文档{statusLabel}
                        </span>
                        <div className="taxonomy-row-actions">
                          <input
                            type="color"
                            className="taxonomy-color-input"
                            aria-label={`标签颜色 ${row.name}`}
                            title={
                              row.status === 'active'
                                ? '编辑标签颜色'
                                : '先勾选显示标签后可编辑颜色'
                            }
                            value={row.color ?? DEFAULT_TAXONOMY_COLOR}
                            onChange={(event) => {
                              void handleColorChange(row, event.target.value);
                            }}
                            disabled={busy || row.status !== 'active'}
                          />
                          {tag !== null && row.status === 'active' ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                startEdit(tag);
                              }}
                              disabled={busy}
                              aria-label={`重命名标签 ${tag.name}`}
                            >
                              <Icon name="edit" size={14} /> 重命名
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {discoveredQuery.isError ? (
            <div className="results-inline-error" role="alert">
              <Icon name="alert" size={15} /> 读取仓库文档标签失败：
              {toApiError(discoveredQuery.error).message}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  void discoveredQuery.refetch();
                }}
              >
                重试
              </button>
            </div>
          ) : null}
        </section>

        <section className="taxonomy-section" aria-label="新建标签">
          <div className="taxonomy-section-head">
            <div>
              <h3 className="taxonomy-section-title">新建标签</h3>
              <p className="taxonomy-section-desc">
                手动创建尚未出现在文档中的标签；文档原文 frontmatter
                中的标签需与标签名称匹配（不区分大小写）才会生效。
              </p>
            </div>
          </div>
          <form
            className="taxonomy-create-form"
            noValidate
            onSubmit={(event) => {
              void handleCreate(event);
            }}
          >
            <div className="form-grid form-grid--2">
              <div className="field">
                <label htmlFor="tag-create-name" className="field-label">
                  标签名称 <span className="req">*</span>
                </label>
                <input
                  id="tag-create-name"
                  className={cx('input', createFieldError && 'input--invalid')}
                  value={createName}
                  maxLength={LIMITS.taxonomyNameMax}
                  onChange={(event) => {
                    setCreateName(event.target.value);
                    setCreateFieldError(null);
                  }}
                  placeholder="例如：机器学习"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={createFieldError ? true : undefined}
                  aria-describedby="tag-create-name-msg"
                  disabled={busy}
                />
                {createFieldError ? (
                  <p id="tag-create-name-msg" className="field-error" role="alert">
                    {createFieldError}
                  </p>
                ) : (
                  <p id="tag-create-name-msg" className="field-hint">
                    最多 {LIMITS.taxonomyNameMax} 个字符，不能包含逗号或分号。
                  </p>
                )}
              </div>
              <TaxonomyColorField
                idPrefix="tag-create"
                label="标签颜色"
                enabled={createColorEnabled}
                color={createColor}
                onEnabledChange={setCreateColorEnabled}
                onColorChange={setCreateColor}
                disabled={busy}
              />
            </div>
            <div className="taxonomy-form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {createTag.isPending ? (
                  <Spinner size="sm" label="正在创建标签" />
                ) : (
                  <Icon name="plus" size={14} />
                )}
                新建标签
              </button>
            </div>
          </form>
        </section>

        <section className="taxonomy-section" aria-label="历史记录">
          <div className="taxonomy-section-head taxonomy-section-head--row">
            <div>
              <h3 className="taxonomy-section-title">历史记录</h3>
              <p className="taxonomy-section-desc">
                当前仓库的仓库增删、分类赋值/清空与标签变更审计记录（按时间倒序）。
              </p>
            </div>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                void historyQuery.refetch();
              }}
              disabled={historyQuery.isFetching}
            >
              <Icon name="refresh" size={14} /> 刷新历史
            </button>
          </div>
          {historyQuery.isPending ? (
            <div className="taxonomy-state" role="status">
              <Spinner size="sm" label="正在加载历史记录" /> 正在加载历史记录…
            </div>
          ) : historyQuery.isError ? (
            <ErrorState
              error={historyQuery.error}
              title="历史记录加载失败"
              compact
              onRetry={() => {
                void historyQuery.refetch();
              }}
            />
          ) : (
            <HistoryList events={historyQuery.data?.items ?? []} />
          )}
        </section>
      </div>
    </Modal>
  );
}
