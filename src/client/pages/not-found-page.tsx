import { Link, useNavigate } from 'react-router-dom';
import { Icon } from '../components/icon';
import { useDocumentTitle } from '../hooks/use-document-title';

export function NotFoundPage() {
  useDocumentTitle('页面不存在');
  const navigate = useNavigate();
  return (
    <div className="not-found-page">
      <div className="state-page-card card">
        <div className="state-icon state-icon--amber">
          <Icon name="search" size={28} />
        </div>
        <div className="eyebrow">404 · PAGE NOT FOUND</div>
        <h1 className="state-page-title">页面走丢了</h1>
        <p className="state-page-text">
          你访问的地址不存在，可能已被移动或输入有误。可以从文档库重新开始。
        </p>
        <div className="state-actions">
          <Link to="/" className="btn btn-primary">
            <Icon name="docs" size={16} /> 返回文档库
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void navigate(-1);
            }}
          >
            <Icon name="arrow-left" size={16} /> 返回上一页
          </button>
        </div>
      </div>
    </div>
  );
}
