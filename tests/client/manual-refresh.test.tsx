import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useDocRepos, useDocStats } from '@client/api/docs';
import { useHealth } from '@client/api/health';
import { useProxyRoutes } from '@client/api/proxy';
import { createQueryClient } from '@client/api/query-client';
import {
  healthFixture,
  installApi,
  renderApp,
  repoCategoriesResponse,
  reposResponse,
  statsFixture,
} from './test-utils';

const emptyRoutes = {
  items: [],
  gateway: { host: '127.0.0.1', port: 8080, baseUrl: 'http://127.0.0.1:8080' },
};

function countRequests(requests: Array<{ url: string }>, path: string): number {
  return requests.filter((request) => request.url === path).length;
}

describe('manual refresh only — no background polling', () => {
  it('does not refetch health, routes, repositories or stats as time passes', async () => {
    vi.useFakeTimers();
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/proxy/routes') return { body: emptyRoutes };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });
    const queryClient = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result, unmount } = renderHook(
      () => ({
        health: useHealth(),
        routes: useProxyRoutes(),
        repos: useDocRepos(),
        stats: useDocStats(),
      }),
      { wrapper },
    );

    // Let the four initial queries settle with fake timers enabled.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      if (
        result.current.health.isSuccess &&
        result.current.routes.isSuccess &&
        result.current.repos.isSuccess &&
        result.current.stats.isSuccess
      ) {
        break;
      }
    }
    expect(result.current.health.isSuccess).toBe(true);
    expect(result.current.routes.isSuccess).toBe(true);
    expect(result.current.repos.isSuccess).toBe(true);
    expect(result.current.stats.isSuccess).toBe(true);
    expect(requests).toHaveLength(4);

    // Previously routes/index polled every 5s, docs stats every 30s and health
    // every 30s. Nothing should be requested simply because time has passed.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(requests).toHaveLength(4);
    expect(result.current.health.isFetching).toBe(false);
    expect(result.current.routes.isFetching).toBe(false);
    expect(result.current.repos.isFetching).toBe(false);
    expect(result.current.stats.isFetching).toBe(false);

    // An explicit refetch still works.
    await act(async () => {
      await Promise.all([
        result.current.health.refetch(),
        result.current.routes.refetch(),
        result.current.repos.refetch(),
        result.current.stats.refetch(),
      ]);
    });
    expect(requests).toHaveLength(8);
    unmount();
    queryClient.clear();
  });

  it('refreshes documents repository cards and summary stats only when 刷新仓库 is clicked', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/docs/repos')).toBe(1);
      expect(countRequests(requests, '/api/v1/docs/stats')).toBe(1);
    });
    // No search/document polling is involved in the default repository-card view.
    expect(requests.some((request) => request.url.startsWith('/api/v1/search'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '刷新仓库' }));
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/docs/repos')).toBe(2);
      expect(countRequests(requests, '/api/v1/docs/stats')).toBe(2);
    });
  });

  it('refreshes index stats only when 刷新统计 is clicked', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/index');
    expect(await screen.findByRole('heading', { level: 1, name: '索引与检索' })).toBeTruthy();
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/docs/stats')).toBe(1);
    });

    fireEvent.click(screen.getByRole('button', { name: '刷新统计' }));
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/docs/stats')).toBe(2);
    });
  });

  it('refreshes proxy routes only when 刷新 is clicked', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/proxy/routes') return { body: emptyRoutes };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/routes');
    expect(await screen.findByRole('heading', { level: 1, name: '代理路由' })).toBeTruthy();
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/proxy/routes')).toBe(1);
    });

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/proxy/routes')).toBe(2);
    });
  });

  it('lets the API status pill refresh health manually without any polling', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/');
    expect(await screen.findByRole('button', { name: 'API 正常' })).toBeTruthy();
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/health')).toBe(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'API 正常' }));
    await waitFor(() => {
      expect(countRequests(requests, '/api/v1/health')).toBe(2);
    });
  });
});
