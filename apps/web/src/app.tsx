import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/layout';
import { ThemeProvider } from './hooks/use-theme';
import { DocDetailPage } from './pages/doc-detail-page';
import { DocsPage } from './pages/docs-page';
import { IndexPage } from './pages/index-page';
import { NotFoundPage } from './pages/not-found-page';
import { RepoDetailPage } from './pages/repo-detail-page';
import { RoutesPage } from './pages/routes-page';

export function App() {
  return (
    <ThemeProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<DocsPage />} />
          <Route path="docs" element={<Navigate to="/" replace />} />
          <Route path="docs/*" element={<DocDetailPage />} />
          <Route path="repos" element={<Navigate to="/" replace />} />
          <Route path="repos/:name" element={<RepoDetailPage />} />
          <Route path="routes" element={<RoutesPage />} />
          <Route path="index" element={<IndexPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </ThemeProvider>
  );
}
