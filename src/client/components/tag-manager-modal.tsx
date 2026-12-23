import { useState, type FormEvent } from 'react';
import type {
  RepoTagCreateInput,
  RepoTagDiscoverItem,
  RepoTagImportResponse,
  RepoTagUpdateInput,
  RepoTagView,
  TaxonomyEvent,
} from '@shared/index.js';
import { LIMITS } from '@shared/index.js';
import {
  useCreateRepoTag,
  useDeleteRepoTag,
  useDiscoverRepoTags,
  useImportRepoTags,
  useRepoTags,
  useRestoreRepoTag,
  useTaxonomyHistory,
  useUpdateRepoTag,
} from '../api/docs';
import { cx } from '../lib/class-names';
import { toApiError, type ApiError } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';
import {
  categoryColorStyle,
  DEFAULT_TAXONOMY_COLOR,
  splitTags,
  validateTaxonomyName,
} from '../lib/taxonomy';
import { ApiErrorBanner, Banner } from './banner';
import { Icon } from './icon';
import { Modal } from './modal';
import { TaxonomyColorField } from './taxonomy-color-field';
import { ErrorState, Spinner } from './ui';

export interface TagManagerModalProps {
  repoName: string;
  repoTitle?: string;
  onClose: () => void;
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
 * Per-repository tag definition manager: create/rename/recolour/soft-delete/
 * restore tags with docCount, discover undefined raw tags and batch-import them,
 * and browse the repo-scoped taxonomy audit history. Mutations invalidate
 * repo/tag/doc/search/stats/history caches through the shared hooks.
 */
export function TagManagerModal({ repoName, repoTitle, onClose }: TagManagerModalProps) {
  const tagsQuery = useRepoTags(repoName, true);
  const historyQuery = useTaxonomyHistory(repoName, 50);
  const createTag = useCreateRepoTag();
  const updateTag = useUpdateRepoTag();
  const deleteTag = useDeleteRepoTag();
  const restoreTag = useRestoreRepoTag();
  const discoverTags = useDiscoverRepoTags();
  const importTags = useImportRepoTags();

  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createColorEnabled, setCreateColorEnabled] = useState(false);
  const [createColor, setCreateColor] = useState(DEFAULT_TAXONOMY_COLOR);
  const [createFieldError, setCreateFieldError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColorEnabled, setEditColorEnabled] = useState(false);
  const [editColor, setEditColor] = useState(DEFAULT_TAXONOMY_COLOR);
  const [editFieldError, setEditFieldError] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<RepoTagDiscoverItem[] | null>(null);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [importResult, setImportResult] = useState<RepoTagImportResponse | null>(null);

  const { active, deleted } = splitTags(tagsQuery.data?.items ?? []);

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
    setDeleteId(null);
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditColorEnabled(tag.color !== null);
    setEditColor(tag.color ?? DEFAULT_TAXONOMY_COLOR);
    setEditFieldError(null);
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditFieldError(null);
  }

  async function handleUpdate(event: FormEvent<HTMLFormElement>, tag: RepoTagView): Promise<void> {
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
    const input: RepoTagUpdateInput = {};
    const nextName = editName.trim();
    if (nextName !== tag.name) {
      input.name = nextName;
    }
    const nextColor = editColorEnabled ? editColor : null;
    if (nextColor !== tag.color) {
      input.color = nextColor;
    }
    if (Object.keys(input).length === 0) {
      setEditingId(null);
      return;
    }
    const result = await runTask(() =>
      updateTag.mutateAsync({ repo: repoName, id: tag.id, input }),
    );
    if (result) {
      setEditingId(null);
    }
  }

  async function handleDelete(tag: RepoTagView): Promise<void> {
    const result = await runTask(() => deleteTag.mutateAsync({ repo: repoName, id: tag.id }));
    if (result) {
      setDeleteId(null);
    }
  }

  async function handleRestore(tag: RepoTagView): Promise<void> {
    await runTask(() => restoreTag.mutateAsync({ repo: repoName, id: tag.id }));
  }

  async function handleDiscover(): Promise<void> {
    setImportResult(null);
    const response = await runTask(() => discoverTags.mutateAsync(repoName));
    if (response) {
      setDiscovered(response.unknown);
      setSelectedNames(new Set(response.unknown.map((item) => item.name)));
    }
  }

  function toggleDiscovered(name: string): void {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  }

  async function handleImport(): Promise<void> {
    if (!discovered || selectedNames.size === 0 || busy) {
      return;
    }
    const names = discovered
      .filter((item) => selectedNames.has(item.name))
      .map((item) => item.name);
    if (names.length === 0) {
      return;
    }
    const result = await runTask(() => importTags.mutateAsync({ repo: repoName, names }));
    if (result) {
      setImportResult(result);
      setDiscovered(null);
      setSelectedNames(new Set());
    }
  }

  return (
    <Modal
      title="管理仓库标签"
      subtitle={`标签定义属于单个仓库；${repoTitle ? `仓库「${repoTitle}」` : repoName} 的文档标签只保留已定义的标签。`}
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

        <section className="taxonomy-section" aria-label="新建标签">
          <div className="taxonomy-section-head">
            <div>
              <h3 className="taxonomy-section-title">新建标签</h3>
              <p className="taxonomy-section-desc">
                文档原文 frontmatter
                中的标签需与标签名称匹配（不区分大小写）才会生效；未定义标签会被忽略（自动登记开启时除外）。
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

        <section className="taxonomy-section" aria-label="现有标签">
          <div className="taxonomy-section-head">
            <div>
              <h3 className="taxonomy-section-title">现有标签</h3>
              <p className="taxonomy-section-desc">
                改名后文档原文中的 frontmatter
                标签需同步改为新名称；旧名会按未定义标签忽略并从文档标签中移除。
              </p>
            </div>
          </div>
          {tagsQuery.isPending ? (
            <div className="taxonomy-state" role="status">
              <Spinner size="sm" label="正在加载标签" /> 正在加载标签…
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
          ) : active.length === 0 ? (
            <p className="taxonomy-empty">
              还没有标签定义；可在上方新建、从未知标签导入，或恢复已删除标签。
            </p>
          ) : (
            <ul className="taxonomy-list">
              {active.map((tag) => {
                const editing = editingId === tag.id;
                const confirmingDelete = deleteId === tag.id;
                return (
                  <li key={tag.id} className="taxonomy-row">
                    {editing ? (
                      <form
                        className="taxonomy-edit-form"
                        noValidate
                        onSubmit={(event) => {
                          void handleUpdate(event, tag);
                        }}
                      >
                        <div className="form-grid form-grid--2">
                          <div className="field">
                            <label htmlFor={`tag-edit-name-${tag.id}`} className="field-label">
                              编辑标签名称 <span className="req">*</span>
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
                          <TaxonomyColorField
                            idPrefix={`tag-edit-${tag.id}`}
                            label="标签颜色"
                            enabled={editColorEnabled}
                            color={editColor}
                            onEnabledChange={setEditColorEnabled}
                            onColorChange={setEditColor}
                            disabled={busy}
                          />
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
                    ) : confirmingDelete ? (
                      <div className="taxonomy-delete-confirm" role="alert">
                        <p>
                          <strong>删除标签「{tag.name}」？</strong>{' '}
                          删除后文档中的该标签会被忽略（原始 frontmatter
                          保留）；之后可在“已删除标签”中恢复。
                        </p>
                        <div className="taxonomy-row-actions">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => {
                              void handleDelete(tag);
                            }}
                            disabled={busy}
                          >
                            {deleteTag.isPending ? (
                              <Spinner size="sm" label="正在删除标签" />
                            ) : (
                              <Icon name="trash" size={14} />
                            )}
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setDeleteId(null);
                            }}
                            disabled={busy}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="taxonomy-row-main">
                        <span className="taxonomy-row-identity">
                          <span
                            className="taxonomy-color-dot"
                            style={categoryColorStyle(tag.color)}
                            aria-hidden="true"
                          />
                          <span className="taxonomy-row-name">#{tag.name}</span>
                          <code className="taxonomy-row-slug">{tag.slug}</code>
                        </span>
                        <span className="taxonomy-row-meta">
                          {formatNumber(tag.docCount)} 篇文档
                        </span>
                        <div className="taxonomy-row-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              startEdit(tag);
                            }}
                            disabled={busy}
                            aria-label={`编辑标签 ${tag.name}`}
                          >
                            <Icon name="edit" size={14} /> 编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm repo-remove-btn"
                            onClick={() => {
                              setError(null);
                              setEditingId(null);
                              setDeleteId(tag.id);
                            }}
                            disabled={busy}
                            aria-label={`删除标签 ${tag.name}`}
                          >
                            <Icon name="trash" size={14} /> 删除
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {deleted.length > 0 ? (
          <section className="taxonomy-section" aria-label="已删除标签">
            <div className="taxonomy-section-head">
              <div>
                <h3 className="taxonomy-section-title">已删除标签</h3>
                <p className="taxonomy-section-desc">
                  恢复后会按文档原始 frontmatter 标签重新匹配并恢复文档标签。
                </p>
              </div>
            </div>
            <ul className="taxonomy-list">
              {deleted.map((tag) => (
                <li key={tag.id} className="taxonomy-row taxonomy-row--deleted">
                  <div className="taxonomy-row-main">
                    <span className="taxonomy-row-identity">
                      <span
                        className="taxonomy-color-dot"
                        style={categoryColorStyle(tag.color)}
                        aria-hidden="true"
                      />
                      <span className="taxonomy-row-name">#{tag.name}</span>
                      <code className="taxonomy-row-slug">{tag.slug}</code>
                    </span>
                    <span className="taxonomy-row-meta">
                      {formatNumber(tag.docCount)} 篇 · 删除于 {formatDateTime(tag.deletedAt)}
                    </span>
                    <div className="taxonomy-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          void handleRestore(tag);
                        }}
                        disabled={busy}
                        aria-label={`恢复标签 ${tag.name}`}
                      >
                        <Icon name="refresh" size={14} /> 恢复
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="taxonomy-section" aria-label="发现并导入未知标签">
          <div className="taxonomy-section-head taxonomy-section-head--row">
            <div>
              <h3 className="taxonomy-section-title">发现未知标签</h3>
              <p className="taxonomy-section-desc">
                扫描当前仓库文档原始 frontmatter 中尚未定义的标签，勾选后批量导入为仓库标签定义。
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                void handleDiscover();
              }}
              disabled={busy}
            >
              {discoverTags.isPending ? (
                <Spinner size="sm" label="正在发现未知标签" />
              ) : (
                <Icon name="search" size={14} />
              )}
              发现未知标签
            </button>
          </div>
          {importResult ? (
            <Banner
              tone={importResult.skipped.length > 0 ? 'warning' : 'success'}
              title="导入完成"
              onClose={() => {
                setImportResult(null);
              }}
            >
              <p>
                已创建 {formatNumber(importResult.created.length)} 个标签，跳过{' '}
                {formatNumber(importResult.skipped.length)} 项。
              </p>
              {importResult.skipped.length > 0 ? (
                <ul className="taxonomy-skipped-list">
                  {importResult.skipped.map((item) => (
                    <li key={`${item.name}-${item.reason}`}>
                      <strong>{item.name}</strong>：{item.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Banner>
          ) : null}
          {discovered !== null ? (
            discovered.length === 0 ? (
              <p className="taxonomy-empty">没有发现未定义标签。</p>
            ) : (
              <div className="taxonomy-discover">
                <div className="taxonomy-discover-actions">
                  <span className="field-hint">
                    已选 {selectedNames.size} / {discovered.length} 项
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setSelectedNames(new Set(discovered.map((item) => item.name)));
                    }}
                    disabled={busy}
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setSelectedNames(new Set());
                    }}
                    disabled={busy}
                  >
                    清空选择
                  </button>
                </div>
                <div className="taxonomy-discover-list" role="group" aria-label="发现未知标签">
                  {discovered.map((item) => (
                    <label key={item.slug} className="taxonomy-discover-item">
                      <input
                        type="checkbox"
                        checked={selectedNames.has(item.name)}
                        onChange={() => {
                          toggleDiscovered(item.name);
                        }}
                        disabled={busy}
                      />
                      <span className="taxonomy-discover-name">#{item.name}</span>
                      <span className="taxonomy-row-meta">{formatNumber(item.docCount)} 篇</span>
                    </label>
                  ))}
                </div>
                <div className="taxonomy-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      void handleImport();
                    }}
                    disabled={busy || selectedNames.size === 0}
                  >
                    {importTags.isPending ? (
                      <Spinner size="sm" label="正在导入标签" />
                    ) : (
                      <Icon name="plus" size={14} />
                    )}
                    导入所选标签（{selectedNames.size}）
                  </button>
                </div>
              </div>
            )
          ) : null}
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
