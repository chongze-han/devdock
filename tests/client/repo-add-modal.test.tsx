import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DocRepoDiscoverResponse } from '@shared/index.js';
import { createQueryClient } from '@client/api/query-client';
import { AddRepoModal } from '@client/components/add-repo-modal';
import {
  errorBody,
  healthFixture,
  installApi,
  jsonResponse,
  repoAlpha,
  repoCategoriesResponse,
  type CapturedRequest,
} from './test-utils';

const discoverResponse: DocRepoDiscoverResponse = {
  provider: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'alpha-docs',
  sourceUrl: 'https://github.com/acme/alpha-docs',
  ref: 'main',
  candidates: [
    { path: 'docs', title: 'Alpha Docs', markdownCount: 12, recommended: false },
    { path: 'CR-2026-001/docs', title: 'CR-2026-001 Docs', markdownCount: 3, recommended: true },
  ],
};

function renderModal() {
  const queryClient = createQueryClient();
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <AddRepoModal onClose={onClose} onAdded={onAdded} />
    </QueryClientProvider>,
  );
  return { ...utils, onClose, onAdded };
}

function postRepoRequests(requests: CapturedRequest[]): CapturedRequest[] {
  return requests.filter(
    (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos',
  );
}

describe('添加仓库 Modal', () => {
  it('validates the URL client-side and can submit without discovery (folder omitted for server auto-select)', async () => {
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '添加文档仓库' })).toBeTruthy();
    expect(
      within(dialog)
        .getByLabelText(/仓库 URL/)
        .getAttribute('data-autofocus'),
    ).not.toBeNull();
    expect(within(dialog).getByText(/仅支持远程仓库/)).toBeTruthy();

    // Empty URL: client-side error, no POST request.
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    expect(await within(dialog).findByText('请填写仓库 URL')).toBeTruthy();
    expect(postRepoRequests(requests)).toHaveLength(0);

    // Non-http value is rejected before calling the API.
    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'ftp://example.com/acme/docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    expect(await within(dialog).findByText(/http:\/\/ 或 https:\/\/ 开头/)).toBeTruthy();
    expect(postRepoRequests(requests)).toHaveLength(0);

    // Valid URL + ref + title, no discovery: folder is omitted (server auto-selects).
    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: '  https://github.com/acme/alpha-docs  ' },
    });
    fireEvent.change(within(dialog).getByLabelText(/分支 \/ tag/), {
      target: { value: ' release/1.0 ' },
    });
    fireEvent.change(within(dialog).getByLabelText(/标题/), {
      target: { value: ' Alpha 资料 ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));

    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      ref: 'release/1.0',
      title: 'Alpha 资料',
      categoryId: null,
      autoRegisterTags: true,
    });
    expect(requests.some((request) => request.url === '/api/v1/docs/repos/discover')).toBe(false);
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('discovers folder candidates, preselects the recommended one, and posts the selected folder', async () => {
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/discover') {
        return { body: discoverResponse };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.change(within(dialog).getByLabelText(/分支 \/ tag/), {
      target: { value: 'main' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '自动发现目录' }));

    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos/discover',
        ),
      ).toBe(true);
    });
    const discoverRequest = requests.find(
      (request) => request.url === '/api/v1/docs/repos/discover',
    );
    expect(discoverRequest?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      ref: 'main',
    });

    // All candidates show their path, title, Markdown count and the recommended badge.
    expect(await within(dialog).findByText('CR-2026-001/docs')).toBeTruthy();
    expect(within(dialog).getByText('Alpha Docs')).toBeTruthy();
    expect(within(dialog).getByText('12 篇 Markdown')).toBeTruthy();
    expect(within(dialog).getByText('3 篇 Markdown')).toBeTruthy();
    expect(within(dialog).getByText('推荐')).toBeTruthy();
    expect(within(dialog).getByText(/发现于 GitHub/)).toBeTruthy();
    expect(within(dialog).getByText(/分支 main/)).toBeTruthy();

    const recommendedRadio = within(dialog).getByRole('radio', { name: /^CR-2026-001\/docs/ });
    const docsRadio = within(dialog).getByRole('radio', { name: /^docs Alpha Docs/ });
    expect((recommendedRadio as HTMLInputElement).checked).toBe(true);
    expect((docsRadio as HTMLInputElement).checked).toBe(false);

    // Selecting another candidate updates the checked radio.
    fireEvent.click(docsRadio);
    expect((docsRadio as HTMLInputElement).checked).toBe(true);
    expect((recommendedRadio as HTMLInputElement).checked).toBe(false);

    fireEvent.change(within(dialog).getByLabelText(/标题/), {
      target: { value: '我的 Alpha' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));

    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      ref: 'main',
      title: '我的 Alpha',
      folder: 'docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('requires a folder in manual mode and submits the trimmed relative path', async () => {
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.click(within(dialog).getByRole('radio', { name: /手动输入文件夹/ }));
    const folderInput = within(dialog).getByLabelText(/文件夹路径/);
    expect(folderInput.getAttribute('placeholder')).toBe('docs 或 CR-2026-001/docs');

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    expect(
      await within(dialog).findByText('请填写文件夹路径，例如 docs 或 CR-2026-001/docs'),
    ).toBeTruthy();
    expect(postRepoRequests(requests)).toHaveLength(0);

    fireEvent.change(folderInput, { target: { value: '  CR-2026-001/docs  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      folder: 'CR-2026-001/docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('shows discovery errors but still allows manual folder submission', async () => {
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/discover') {
        return {
          status: 502,
          body: errorBody('DISCOVERY_FAILED', '无法访问远端仓库（认证失败）', undefined, 'req-d'),
        };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '自动发现目录' }));

    expect(await within(dialog).findByText('自动发现目录失败')).toBeTruthy();
    expect(within(dialog).getByText('无法访问远端仓库（认证失败）')).toBeTruthy();
    expect(within(dialog).getByText(/自动发现失败不影响提交/)).toBeTruthy();
    // Discovery failed but the form is still usable: choose manual input and submit.
    fireEvent.click(within(dialog).getByRole('radio', { name: /手动输入文件夹/ }));
    fireEvent.change(within(dialog).getByLabelText(/文件夹路径/), {
      target: { value: 'docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      folder: 'docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('turns REPO_FOLDER_REQUIRED error candidates into selectable options and retries with the chosen folder', async () => {
    let postCount = 0;
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        postCount += 1;
        if (postCount === 1) {
          return {
            status: 400,
            body: errorBody(
              'REPO_FOLDER_REQUIRED',
              '仓库内有多个可用的文档目录，请指定 folder',
              { candidates: discoverResponse.candidates },
              'req-folder',
            ),
          };
        }
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));

    expect(await within(dialog).findByText('需要选择文档文件夹')).toBeTruthy();
    expect(within(dialog).getByText('仓库内有多个可用的文档目录，请指定 folder')).toBeTruthy();
    expect(within(dialog).getByText('服务端找到了多个可选目录')).toBeTruthy();
    expect(await within(dialog).findByText('CR-2026-001/docs')).toBeTruthy();
    expect(within(dialog).getByText('推荐')).toBeTruthy();

    // The recommended server candidate is preselected; the first request had no folder.
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    const recommendedRadio = within(dialog).getByRole('radio', { name: /^CR-2026-001\/docs/ });
    const docsRadio = within(dialog).getByRole('radio', { name: /^docs Alpha Docs/ });
    expect((recommendedRadio as HTMLInputElement).checked).toBe(true);

    fireEvent.click(docsRadio);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(2);
    });
    expect(postRepoRequests(requests)[1]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      folder: 'docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('falls back to manual entry when discovery finds no candidates', async () => {
    const requests = installApi((request) => {
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/discover') {
        return { body: { ...discoverResponse, candidates: [] } };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '自动发现目录' }));

    expect(await within(dialog).findByText('未发现常见的文档目录')).toBeTruthy();
    expect(within(dialog).getByText(/请选择「手动输入文件夹」/)).toBeTruthy();
    const manualRadio = within(dialog).getByRole('radio', { name: /手动输入文件夹/ });
    expect((manualRadio as HTMLInputElement).checked).toBe(true);

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    expect(
      await within(dialog).findByText('请填写文件夹路径，例如 docs 或 CR-2026-001/docs'),
    ).toBeTruthy();
    expect(requests.some((request) => request.url === '/api/v1/docs/repos')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText(/文件夹路径/), {
      target: { value: 'docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      folder: 'docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('disables discovery/submit while pending and shows loading labels during a slow discover and add', async () => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === '/api/v1/docs/repo-categories') {
          return Promise.resolve(jsonResponse(repoCategoriesResponse, 200));
        }
        return new Promise<Response>((resolve) => {
          pending.push(resolve);
        });
      }),
    );
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.click(within(dialog).getByRole('radio', { name: /手动输入文件夹/ }));
    fireEvent.change(within(dialog).getByLabelText(/文件夹路径/), {
      target: { value: 'docs' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: '自动发现目录' }));
    const discoveringButton = await within(dialog).findByRole('button', { name: /正在发现/ });
    expect((discoveringButton as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: '确认添加' }).disabled,
    ).toBe(true);
    await act(async () => {
      pending[0]?.(jsonResponse({ ...discoverResponse, candidates: [] }, 200));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(within(dialog).getByText('未发现常见的文档目录')).toBeTruthy();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));
    const submittingButton = await within(dialog).findByRole('button', { name: /正在添加/ });
    expect((submittingButton as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: '取消' }).disabled).toBe(
      true,
    );
    await act(async () => {
      pending[1]?.(jsonResponse(repoAlpha, 201));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });

  it('lets the user pick a repository category and toggle autoRegisterTags (default checked) in the payload', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: repoAlpha };
      }
      return { status: 500, body: errorBody('UNEXPECTED', `unexpected ${request.url}`) };
    });
    const { onAdded } = renderModal();
    const dialog = await screen.findByRole('dialog');

    const autoCheckbox = within(dialog).getByRole<HTMLInputElement>('checkbox', {
      name: /自动登记新标签/,
    });
    expect(autoCheckbox.checked).toBe(true);
    expect(
      within(dialog).getByText(/仅导入时选择，开启后初始化及 sync 自动登记新标签/),
    ).toBeTruthy();

    const categorySelect = within(dialog).getByLabelText<HTMLSelectElement>(/仓库分类/);
    expect(categorySelect.value).toBe('');
    expect(categorySelect.options[0]?.textContent).toBe('未分类');
    expect(await within(dialog).findByRole('option', { name: '课程笔记仓库' })).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/alpha-docs' },
    });
    fireEvent.change(categorySelect, { target: { value: 'cat-course' } });
    fireEvent.click(autoCheckbox);
    expect(autoCheckbox.checked).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));

    await waitFor(() => {
      expect(postRepoRequests(requests)).toHaveLength(1);
    });
    expect(postRepoRequests(requests)[0]?.body).toEqual({
      url: 'https://github.com/acme/alpha-docs',
      categoryId: 'cat-course',
      autoRegisterTags: false,
    });
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(repoAlpha);
    });
  });
});
