import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

// 异步数据区统一按「加载 → 错误 → 空 → 内容」渲染：顺序反了会闪出假空态。
// 骨架延迟出现、至少保持 300ms 由 CSS 控制；这里只负责状态判断与可访问性属性。
type Props = {
  loading: boolean;
  error?: string;
  empty?: boolean;
  loadingText?: string;
  emptyText?: string;
  onRetry?: () => void;
  children: ReactNode;
};

export function AsyncRegion({ loading, error, empty = false, loadingText = '正在读取…', emptyText = '这里还没有内容。', onRetry, children }: Props) {
  if (loading) {
    return <div className="async-region async-region-loading" aria-busy="true" role="status">
      <span className="async-region-skeleton" aria-hidden="true" />
      <p>{loadingText}</p>
    </div>;
  }
  if (error) {
    return <div className="async-region async-region-error" role="alert">
      <p>{error}</p>
      {onRetry && <button type="button" className="sa-button" onClick={onRetry}><RefreshCw size={13} />重试</button>}
    </div>;
  }
  if (empty) return <div className="async-region async-region-empty"><p>{emptyText}</p></div>;
  return <>{children}</>;
}
