import { useState, type FormEvent } from 'react';
import type {
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoFolderCandidate,
  DocRepoView,
} from '@shared/index.js';
import { useAddRepo, useDiscoverRepo, useRepoCategories } from '../api/docs';
import { cx } from '../lib/class-names';
import { extractFieldErrors, toApiError, type ApiError } from '../lib/errors';
import {
  buildAddRepoRequest,
  extractRepoCandidates,
  pickDefaultCandidate,
  providerLabel,
  validateRepoUrl,
} from '../lib/repos';
import { ApiErrorBanner, Banner } from './banner';
import { Icon } from './icon';
import { Modal } from './modal';
import { Switch } from './switch';
import { Badge, Spinner } from './ui';

export interface AddRepoModalProps {
  onClose: () => void;
  /** Called after POST /docs/repos succeeds; the parent usually navigates to the new repo. */
  onAdded: (repo: DocRepoView) => void;
}

type FolderChoice = 'auto' | 'candidate' | 'manual';
type FieldKey = 'url' | 'ref' | 'title' | 'folder';
type FieldErrors = Partial<Record<FieldKey, string>>;

const FIELD_KEYS: readonly FieldKey[] = ['url', 'ref', 'title', 'folder'];

function FieldMessage({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  if (error) {
    return (
      <p id={id} className="field-error" role="alert">
        {error}
      </p>
    );
  }
  return hint ? (
    <p id={id} className="field-hint">
      {hint}
    </p>
  ) : null;
}

function mapServerFieldErrors(details: unknown): FieldErrors {
  const raw = extractFieldErrors(details);
  const result: FieldErrors = {};
  for (const key of FIELD_KEYS) {
    const message = raw[key];
    if (typeof message === 'string' && message.trim()) {
      result[key] = message;
    }
  }
  return result;
}

function submitErrorTitle(error: ApiError): string {
  if (error.code === 'REPO_FOLDER_REQUIRED') {
    return '需要选择文档文件夹';
  }
  if (error.status === 409 || /EXIST/i.test(error.code)) {
    return '仓库已存在';
  }
  if (error.isAuth) {
    return '需要访问令牌';
  }
  if (error.status === 400) {
    return '仓库信息未通过校验';
  }
  return '添加仓库失败';
}

/**
 * Add repository modal: URL + optional ref/title, automatic folder discovery
 * (`POST /docs/repos/discover`) or manual folder entry, then `POST /docs/repos`.
 * Discovery failure never blocks submission; server `REPO_FOLDER_REQUIRED`
 * candidate lists are shown as selectable options.
 */
export function AddRepoModal({ onClose, onAdded }: AddRepoModalProps) {
  const addRepo = useAddRepo();
  const discover = useDiscoverRepo();
  const categoriesQuery = useRepoCategories();
  const [url, setUrl] = useState('');
  const [ref, setRef] = useState('');
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [autoRegisterTags, setAutoRegisterTags] = useState(true);
  const [folderChoice, setFolderChoice] = useState<FolderChoice>('auto');
  const [selectedCandidate, setSelectedCandidate] = useState('');
  const [manualFolder, setManualFolder] = useState('');
  const [candidates, setCandidates] = useState<DocRepoFolderCandidate[]>([]);
  const [discovery, setDiscovery] = useState<DocRepoDiscoverResponse | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<ApiError | null>(null);
  const [discoverError, setDiscoverError] = useState<ApiError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const discovering = discover.isPending;

  function clearErrors(...keys: FieldKey[]): void {
    setErrors((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setSubmitError(null);
  }

  function resetDiscoveryForNewSource(): void {
    setDiscovery(null);
    setCandidates([]);
    setSelectedCandidate('');
    setDiscoverError(null);
    setFolderChoice((prev) => (prev === 'candidate' ? 'auto' : prev));
  }

  function handleUrlChange(value: string): void {
    setUrl(value);
    resetDiscoveryForNewSource();
    clearErrors('url', 'folder');
  }

  function handleRefChange(value: string): void {
    setRef(value);
    resetDiscoveryForNewSource();
    clearErrors('ref');
  }

  function chooseMode(mode: 'auto' | 'manual'): void {
    setFolderChoice(mode);
    clearErrors('folder');
  }

  function chooseCandidate(path: string): void {
    setFolderChoice('candidate');
    setSelectedCandidate(path);
    clearErrors('folder');
  }

  async function handleDiscover(): Promise<void> {
    if (discovering || submitting) {
      return;
    }
    const urlError = validateRepoUrl(url);
    if (urlError) {
      setErrors((prev) => ({ ...prev, url: urlError }));
      return;
    }
    clearErrors('url', 'folder');
    setDiscoverError(null);
    setDiscovery(null);
    setCandidates([]);
    setSelectedCandidate('');
    const payload: DocRepoDiscoverRequest = { url: url.trim() };
    if (ref.trim()) {
      payload.ref = ref.trim();
    }
    try {
      const response = await discover.mutateAsync(payload);
      setDiscovery(response);
      setCandidates(response.candidates);
      const preferred = pickDefaultCandidate(response.candidates);
      if (preferred) {
        setFolderChoice('candidate');
        setSelectedCandidate(preferred.path);
      } else {
        setFolderChoice('manual');
      }
    } catch (error) {
      setDiscoverError(toApiError(error));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting || discovering) {
      return;
    }
    const nextErrors: FieldErrors = {};
    const urlError = validateRepoUrl(url);
    if (urlError) {
      nextErrors.url = urlError;
    }
    if (ref.trim().length > 200) {
      nextErrors.ref = '分支或 tag 不能超过 200 个字符';
    }
    if (title.trim().length > 80) {
      nextErrors.title = '标题不能超过 80 个字符';
    }
    if (folderChoice === 'candidate' && !selectedCandidate) {
      nextErrors.folder = '请选择发现结果中的文档文件夹，或改用手动输入';
    }
    if (folderChoice === 'manual') {
      const manual = manualFolder.trim();
      if (!manual) {
        nextErrors.folder = '请填写文件夹路径，例如 docs 或 CR-2026-001/docs';
      } else if (manual.length > 512) {
        nextErrors.folder = '文件夹路径不能超过 512 个字符';
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const folder =
      folderChoice === 'candidate'
        ? selectedCandidate
        : folderChoice === 'manual'
          ? manualFolder.trim()
          : undefined;
    const payload = buildAddRepoRequest({
      url,
      ref,
      title,
      folder,
      categoryId: categoryId || null,
      autoRegisterTags,
    });
    setSubmitting(true);
    setSubmitError(null);
    try {
      const repo = await addRepo.mutateAsync(payload);
      onAdded(repo);
    } catch (error) {
      const apiError = toApiError(error);
      setSubmitError(apiError);
      const fieldErrors = mapServerFieldErrors(apiError.details);
      if (apiError.code === 'REPO_FOLDER_REQUIRED') {
        const serverCandidates = extractRepoCandidates(apiError.details);
        if (serverCandidates.length > 0) {
          setCandidates(serverCandidates);
          const preferred = pickDefaultCandidate(serverCandidates);
          if (preferred) {
            setFolderChoice('candidate');
            setSelectedCandidate(preferred.path);
            delete fieldErrors.folder;
          }
        } else {
          setFolderChoice('manual');
          fieldErrors.folder = '请填写或选择文档文件夹后重新提交';
        }
      }
      setErrors((prev) => ({ ...prev, ...fieldErrors }));
    } finally {
      setSubmitting(false);
    }
  }

  const showFolderChoiceError =
    Boolean(errors.folder) && folderChoice !== 'manual' ? errors.folder : undefined;
  const activeCategories = (categoriesQuery.data?.items ?? []).filter(
    (category) => category.deletedAt === null,
  );

  return (
    <Modal
      title="添加文档仓库"
      subtitle="从 GitHub 或 Gitea 仓库的文档目录导入 Markdown；仅支持远程仓库。"
      icon="git"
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
          <button
            type="submit"
            form="add-repo-form"
            className="btn btn-primary"
            disabled={submitting || discovering}
          >
            {submitting ? (
              <Spinner size="sm" label="正在添加仓库" />
            ) : (
              <Icon name="plus" size={16} />
            )}
            {submitting ? '正在添加…' : '确认添加'}
          </button>
        </>
      }
    >
      <form
        id="add-repo-form"
        className="add-repo-form"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        {submitError ? (
          <ApiErrorBanner
            error={submitError}
            title={submitErrorTitle(submitError)}
            onClose={() => {
              setSubmitError(null);
            }}
          />
        ) : null}
        {submitError?.code === 'REPO_FOLDER_REQUIRED' &&
        candidates.length > 0 &&
        folderChoice === 'candidate' ? (
          <Banner tone="info" title="服务端找到了多个可选目录">
            <p>请从下方候选中选择文档文件夹，然后重新提交。</p>
          </Banner>
        ) : null}

        <section className="form-section">
          <div className="form-section-head">
            <div>
              <h3 className="form-section-title">仓库来源</h3>
              <p className="form-section-desc">
                填写仓库 URL；可带分支路径或单独指定 ref。标题留空时由服务端自动生成。
              </p>
            </div>
          </div>
          <div className="field">
            <label htmlFor="repo-source-url" className="field-label">
              仓库 URL <span className="req">*</span>
            </label>
            <input
              id="repo-source-url"
              data-autofocus
              className={cx('input', errors.url && 'input--invalid')}
              type="url"
              value={url}
              onChange={(event) => {
                handleUrlChange(event.target.value);
              }}
              placeholder="https://github.com/owner/repo"
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={errors.url ? true : undefined}
              aria-describedby="repo-source-url-msg"
            />
            <FieldMessage
              id="repo-source-url-msg"
              error={errors.url}
              hint="GitHub 示例：https://github.com/owner/repo；Gitea 示例：http://gitea.example.com/owner/repo/src/branch/main/docs"
            />
          </div>
          <div className="form-grid form-grid--2">
            <div className="field">
              <label htmlFor="repo-source-ref" className="field-label">
                分支 / tag <span className="optional">可选</span>
              </label>
              <input
                id="repo-source-ref"
                className={cx('input', errors.ref && 'input--invalid')}
                value={ref}
                onChange={(event) => {
                  handleRefChange(event.target.value);
                }}
                placeholder="留空使用默认分支"
                maxLength={200}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errors.ref ? true : undefined}
                aria-describedby="repo-source-ref-msg"
              />
              <FieldMessage
                id="repo-source-ref-msg"
                error={errors.ref}
                hint="分支、tag 或提交 ref；留空表示仓库的默认分支。"
              />
            </div>
            <div className="field">
              <label htmlFor="repo-source-title" className="field-label">
                标题 <span className="optional">可选</span>
              </label>
              <input
                id="repo-source-title"
                className={cx('input', errors.title && 'input--invalid')}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  clearErrors('title');
                }}
                placeholder="留空自动生成"
                maxLength={120}
                autoComplete="off"
                aria-invalid={errors.title ? true : undefined}
                aria-describedby="repo-source-title-msg"
              />
              <FieldMessage
                id="repo-source-title-msg"
                error={errors.title}
                hint="显示在仓库卡片和详情页；留空由服务端根据仓库或目录名生成。"
              />
            </div>
          </div>
        </section>

        <section className="form-section">
          <div className="form-section-head">
            <div>
              <h3 className="form-section-title">分类与标签</h3>
              <p className="form-section-desc">
                分类与标签策略仅在导入时选择；之后可在仓库详情页调整分类并管理标签。
              </p>
            </div>
          </div>
          <div className="form-grid form-grid--2">
            <div className="field">
              <label htmlFor="repo-category-select" className="field-label">
                仓库分类 <span className="optional">可选</span>
              </label>
              <select
                id="repo-category-select"
                className="input"
                value={categoryId}
                onChange={(event) => {
                  setCategoryId(event.target.value);
                }}
                disabled={submitting}
                aria-describedby="repo-category-msg"
              >
                <option value="">未分类</option>
                {activeCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
              <FieldMessage
                id="repo-category-msg"
                hint={
                  categoriesQuery.isError
                    ? '分类列表加载失败；可先提交，稍后在仓库详情页设置分类。'
                    : '不选择则归为未分类；分类用于文档库的分组筛选。'
                }
              />
            </div>
            <div className="field repo-auto-tags-field">
              <span className="field-label">标签策略</span>
              <Switch
                checked={autoRegisterTags}
                onChange={setAutoRegisterTags}
                disabled={submitting}
                label="自动登记新标签"
                description="仅导入时选择，开启后初始化及 sync 自动登记新标签；关闭时忽略未定义标签。"
              />
            </div>
          </div>
        </section>

        <section className="form-section">
          <div className="form-section-head form-section-head--row">
            <div>
              <h3 className="form-section-title">文档文件夹</h3>
              <p className="form-section-desc">
                选择仓库中存放 Markdown 的目录。可以先自动发现候选，也可以手动输入相对路径。
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm repo-discover-btn"
              onClick={() => {
                void handleDiscover();
              }}
              disabled={discovering || submitting}
            >
              {discovering ? (
                <Spinner size="sm" label="正在发现目录" />
              ) : (
                <Icon name="search" size={15} />
              )}
              {discovering ? '正在发现…' : '自动发现目录'}
            </button>
          </div>

          {discoverError ? (
            <div className="repo-discover-error">
              <ApiErrorBanner
                error={discoverError}
                title="自动发现目录失败"
                onClose={() => {
                  setDiscoverError(null);
                }}
              />
              <p className="field-hint">
                自动发现失败不影响提交：可以继续手动输入文件夹，或直接提交由服务端自动选择。
              </p>
            </div>
          ) : null}

          {discovery ? (
            <div className="repo-discover-summary">
              <Icon name="check-circle" size={15} />
              <span>
                发现于 {providerLabel(discovery.provider)} ·{' '}
                <code>
                  {discovery.owner}/{discovery.repo}
                </code>{' '}
                · 分支 {discovery.ref ?? '默认分支'}
              </span>
            </div>
          ) : null}

          {discovery && candidates.length === 0 ? (
            <Banner tone="warning" title="未发现常见的文档目录">
              <p>未找到可自动推荐的 docs 目录，请选择「手动输入文件夹」并填写路径后提交。</p>
            </Banner>
          ) : null}

          <fieldset className="repo-folder-fieldset">
            <legend className="sr-only">文档文件夹选项</legend>
            <label
              className={cx('repo-option', folderChoice === 'auto' && 'repo-option--selected')}
            >
              <input
                type="radio"
                name="repo-folder-mode"
                value="auto"
                checked={folderChoice === 'auto'}
                onChange={() => {
                  chooseMode('auto');
                }}
              />
              <span className="repo-option-body">
                <span className="repo-option-title">由服务端自动选择</span>
                <span className="repo-option-desc">
                  不指定 folder 直接提交；服务端会自动选择文档目录，存在多个候选时会返回可选目录。
                </span>
              </span>
            </label>

            {candidates.map((candidate) => (
              <label
                key={candidate.path}
                className={cx(
                  'repo-option',
                  'repo-candidate',
                  folderChoice === 'candidate' &&
                    selectedCandidate === candidate.path &&
                    'repo-option--selected',
                )}
              >
                <input
                  type="radio"
                  name="repo-folder-mode"
                  value={`candidate:${candidate.path}`}
                  checked={folderChoice === 'candidate' && selectedCandidate === candidate.path}
                  onChange={() => {
                    chooseCandidate(candidate.path);
                  }}
                />
                <span className="repo-option-body">
                  <span className="repo-candidate-head">
                    <code className="repo-candidate-path">{candidate.path}</code>
                    {candidate.recommended ? <Badge tone="teal">推荐</Badge> : null}
                  </span>
                  <span className="repo-candidate-meta">
                    <span>{candidate.title}</span>
                    <span>{candidate.markdownCount} 篇 Markdown</span>
                  </span>
                </span>
              </label>
            ))}

            <label
              className={cx(
                'repo-option',
                'repo-option--manual',
                folderChoice === 'manual' && 'repo-option--selected',
              )}
            >
              <input
                type="radio"
                name="repo-folder-mode"
                value="manual"
                checked={folderChoice === 'manual'}
                onChange={() => {
                  chooseMode('manual');
                }}
              />
              <span className="repo-option-body">
                <span className="repo-option-title">手动输入文件夹</span>
                <span className="repo-option-desc">
                  直接填写仓库内的相对目录，例如 docs 或 CR-2026-001/docs。
                </span>
              </span>
            </label>

            {folderChoice === 'manual' ? (
              <div className="field repo-manual-folder">
                <label htmlFor="repo-manual-folder-input" className="field-label">
                  文件夹路径 <span className="req">*</span>
                </label>
                <input
                  id="repo-manual-folder-input"
                  className={cx('input', errors.folder && 'input--invalid')}
                  value={manualFolder}
                  onChange={(event) => {
                    setManualFolder(event.target.value);
                    clearErrors('folder');
                  }}
                  placeholder="docs 或 CR-2026-001/docs"
                  maxLength={512}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={errors.folder ? true : undefined}
                  aria-describedby="repo-manual-folder-msg"
                />
                <FieldMessage
                  id="repo-manual-folder-msg"
                  error={errors.folder}
                  hint="相对仓库根目录，不要以 / 开头；嵌套目录用 / 分隔，例如 docs 或 CR-2026-001/docs。"
                />
              </div>
            ) : null}
          </fieldset>
          {showFolderChoiceError ? (
            <p className="field-error" role="alert">
              {showFolderChoiceError}
            </p>
          ) : null}
        </section>
      </form>
    </Modal>
  );
}
