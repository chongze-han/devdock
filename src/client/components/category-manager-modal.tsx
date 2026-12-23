import { useState, type FormEvent } from 'react';
import type {
  RepoCategoryCreateInput,
  RepoCategoryUpdateInput,
  RepoCategoryView,
} from '@shared/index.js';
import { LIMITS } from '@shared/index.js';
import {
  useCreateRepoCategory,
  useDeleteRepoCategory,
  useRepoCategories,
  useRestoreRepoCategory,
  useUpdateRepoCategory,
} from '../api/docs';
import { cx } from '../lib/class-names';
import { toApiError, type ApiError } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';
import {
  categoryColorStyle,
  DEFAULT_TAXONOMY_COLOR,
  splitCategories,
  validateTaxonomyName,
} from '../lib/taxonomy';
import { ApiErrorBanner } from './banner';
import { ErrorState, Spinner } from './ui';
import { Icon } from './icon';
import { Modal } from './modal';
import { TaxonomyColorField } from './taxonomy-color-field';

export interface CategoryManagerModalProps {
  onClose: () => void;
}

/**
 * Global repository category dictionary manager. Supports creating categories,
 * inline rename/recolour, soft delete with an explicit “clears repo membership”
 * warning, and restoring tombstones. Mutations invalidate repos/docs/search/
 * stats/category/taxonomy caches via the shared hooks.
 */
export function CategoryManagerModal({ onClose }: CategoryManagerModalProps) {
  const categoriesQuery = useRepoCategories(true);
  const createCategory = useCreateRepoCategory();
  const updateCategory = useUpdateRepoCategory();
  const deleteCategory = useDeleteRepoCategory();
  const restoreCategory = useRestoreRepoCategory();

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

  const { active, deleted } = splitCategories(categoriesQuery.data?.items ?? []);

  async function runAction(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) {
      return false;
    }
    setError(null);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (caught) {
      setError(toApiError(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    const nameError = validateTaxonomyName(createName, LIMITS.taxonomyNameMax, '分类名称');
    if (nameError) {
      setCreateFieldError(nameError);
      return;
    }
    setCreateFieldError(null);
    const input: RepoCategoryCreateInput = { name: createName.trim() };
    if (createColorEnabled) {
      input.color = createColor;
    }
    const ok = await runAction(async () => {
      await createCategory.mutateAsync(input);
    });
    if (ok) {
      setCreateName('');
      setCreateColorEnabled(false);
      setCreateColor(DEFAULT_TAXONOMY_COLOR);
    }
  }

  function startEdit(category: RepoCategoryView): void {
    setError(null);
    setDeleteId(null);
    setEditingId(category.id);
    setEditName(category.name);
    setEditColorEnabled(category.color !== null);
    setEditColor(category.color ?? DEFAULT_TAXONOMY_COLOR);
    setEditFieldError(null);
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditFieldError(null);
  }

  async function handleUpdate(
    event: FormEvent<HTMLFormElement>,
    category: RepoCategoryView,
  ): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    const nameError = validateTaxonomyName(editName, LIMITS.taxonomyNameMax, '分类名称');
    if (nameError) {
      setEditFieldError(nameError);
      return;
    }
    setEditFieldError(null);
    const input: RepoCategoryUpdateInput = {};
    const nextName = editName.trim();
    if (nextName !== category.name) {
      input.name = nextName;
    }
    const nextColor = editColorEnabled ? editColor : null;
    if (nextColor !== category.color) {
      input.color = nextColor;
    }
    if (Object.keys(input).length === 0) {
      setEditingId(null);
      return;
    }
    const ok = await runAction(async () => {
      await updateCategory.mutateAsync({ id: category.id, input });
    });
    if (ok) {
      setEditingId(null);
    }
  }

  async function handleDelete(category: RepoCategoryView): Promise<void> {
    const ok = await runAction(async () => {
      await deleteCategory.mutateAsync(category.id);
    });
    if (ok) {
      setDeleteId(null);
    }
  }

  async function handleRestore(category: RepoCategoryView): Promise<void> {
    await runAction(async () => {
      await restoreCategory.mutateAsync(category.id);
    });
  }

  return (
    <Modal
      title="管理仓库分类"
      subtitle="仓库分类是全局字典，每个仓库最多归属一个分类；分类用于文档库筛选与展示。"
      icon="layers"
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
            title="分类操作失败"
            onClose={() => {
              setError(null);
            }}
          />
        ) : null}

        <section className="taxonomy-section" aria-label="新建分类">
          <div className="taxonomy-section-head">
            <div>
              <h3 className="taxonomy-section-title">新建分类</h3>
              <p className="taxonomy-section-desc">
                名称会作为分类的稳定标识（slug）并用于展示；可随时改名或改色。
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
                <label htmlFor="category-create-name" className="field-label">
                  分类名称 <span className="req">*</span>
                </label>
                <input
                  id="category-create-name"
                  className={cx('input', createFieldError && 'input--invalid')}
                  value={createName}
                  maxLength={LIMITS.taxonomyNameMax}
                  onChange={(event) => {
                    setCreateName(event.target.value);
                    setCreateFieldError(null);
                  }}
                  placeholder="例如：科研仓库"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={createFieldError ? true : undefined}
                  aria-describedby="category-create-name-msg"
                  disabled={busy}
                />
                {createFieldError ? (
                  <p id="category-create-name-msg" className="field-error" role="alert">
                    {createFieldError}
                  </p>
                ) : (
                  <p id="category-create-name-msg" className="field-hint">
                    最多 {LIMITS.taxonomyNameMax} 个字符，不能包含逗号或分号。
                  </p>
                )}
              </div>
              <TaxonomyColorField
                idPrefix="category-create"
                label="分类颜色"
                enabled={createColorEnabled}
                color={createColor}
                onEnabledChange={setCreateColorEnabled}
                onColorChange={setCreateColor}
                disabled={busy}
              />
            </div>
            <div className="taxonomy-form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {createCategory.isPending ? (
                  <Spinner size="sm" label="正在创建分类" />
                ) : (
                  <Icon name="plus" size={14} />
                )}
                新建分类
              </button>
            </div>
          </form>
        </section>

        <section className="taxonomy-section" aria-label="现有分类">
          <div className="taxonomy-section-head">
            <div>
              <h3 className="taxonomy-section-title">现有分类</h3>
              <p className="taxonomy-section-desc">
                删除分类会清空引用该分类的仓库归属（仓库与文档本身不受影响），之后可恢复分类字典项。
              </p>
            </div>
          </div>
          {categoriesQuery.isPending ? (
            <div className="taxonomy-state" role="status">
              <Spinner size="sm" label="正在加载分类" /> 正在加载分类…
            </div>
          ) : categoriesQuery.isError ? (
            <ErrorState
              error={categoriesQuery.error}
              title="分类列表加载失败"
              compact
              onRetry={() => {
                void categoriesQuery.refetch();
              }}
            />
          ) : active.length === 0 ? (
            <p className="taxonomy-empty">还没有分类；可在上方新建，或恢复已删除的分类。</p>
          ) : (
            <ul className="taxonomy-list">
              {active.map((category) => {
                const editing = editingId === category.id;
                const confirmingDelete = deleteId === category.id;
                return (
                  <li key={category.id} className="taxonomy-row">
                    {editing ? (
                      <form
                        className="taxonomy-edit-form"
                        noValidate
                        onSubmit={(event) => {
                          void handleUpdate(event, category);
                        }}
                      >
                        <div className="form-grid form-grid--2">
                          <div className="field">
                            <label
                              htmlFor={`category-edit-name-${category.id}`}
                              className="field-label"
                            >
                              编辑分类名称 <span className="req">*</span>
                            </label>
                            <input
                              id={`category-edit-name-${category.id}`}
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
                              aria-describedby={`category-edit-name-msg-${category.id}`}
                              disabled={busy}
                            />
                            {editFieldError ? (
                              <p
                                id={`category-edit-name-msg-${category.id}`}
                                className="field-error"
                                role="alert"
                              >
                                {editFieldError}
                              </p>
                            ) : (
                              <p
                                id={`category-edit-name-msg-${category.id}`}
                                className="field-hint"
                              >
                                改名后分类标识（slug）同步更新，已归属仓库保持关联。
                              </p>
                            )}
                          </div>
                          <TaxonomyColorField
                            idPrefix={`category-edit-${category.id}`}
                            label="分类颜色"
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
                          <strong>删除分类「{category.name}」？</strong> 这会清空{' '}
                          {formatNumber(category.repoCount)}{' '}
                          个仓库的分类归属（仓库本身与文档不会被删除）；之后可在“已删除分类”中恢复分类字典项。
                        </p>
                        <div className="taxonomy-row-actions">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => {
                              void handleDelete(category);
                            }}
                            disabled={busy}
                          >
                            {deleteCategory.isPending ? (
                              <Spinner size="sm" label="正在删除分类" />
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
                            style={categoryColorStyle(category.color)}
                            aria-hidden="true"
                          />
                          <span className="taxonomy-row-name">{category.name}</span>
                          <code className="taxonomy-row-slug">{category.slug}</code>
                        </span>
                        <span className="taxonomy-row-meta">
                          {formatNumber(category.repoCount)} 个仓库
                        </span>
                        <div className="taxonomy-row-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              startEdit(category);
                            }}
                            disabled={busy}
                            aria-label={`编辑分类 ${category.name}`}
                          >
                            <Icon name="edit" size={14} /> 编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm repo-remove-btn"
                            onClick={() => {
                              setError(null);
                              setEditingId(null);
                              setDeleteId(category.id);
                            }}
                            disabled={busy}
                            aria-label={`删除分类 ${category.name}`}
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
          <section className="taxonomy-section" aria-label="已删除分类">
            <div className="taxonomy-section-head">
              <div>
                <h3 className="taxonomy-section-title">已删除分类</h3>
                <p className="taxonomy-section-desc">
                  恢复只恢复分类字典项；之前被清空的仓库归属不会自动恢复。
                </p>
              </div>
            </div>
            <ul className="taxonomy-list">
              {deleted.map((category) => (
                <li key={category.id} className="taxonomy-row taxonomy-row--deleted">
                  <div className="taxonomy-row-main">
                    <span className="taxonomy-row-identity">
                      <span
                        className="taxonomy-color-dot"
                        style={categoryColorStyle(category.color)}
                        aria-hidden="true"
                      />
                      <span className="taxonomy-row-name">{category.name}</span>
                      <code className="taxonomy-row-slug">{category.slug}</code>
                    </span>
                    <span className="taxonomy-row-meta">
                      删除于 {formatDateTime(category.deletedAt)}
                    </span>
                    <div className="taxonomy-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          void handleRestore(category);
                        }}
                        disabled={busy}
                        aria-label={`恢复分类 ${category.name}`}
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
      </div>
    </Modal>
  );
}
