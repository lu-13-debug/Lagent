import { Suspense, lazy } from 'react';

// Markdown 解析占首包的大头；首屏没有助手正文时不必下载。
const MarkdownImpl = lazy(() => import('./MobileMarkdownImpl'));

export function MobileMarkdown({ text, externalLinks = false }: { text: string; externalLinks?: boolean }) {
  return <Suspense fallback={<div className="mob-md-plain">{text}</div>}>
    <MarkdownImpl text={text} externalLinks={externalLinks} />
  </Suspense>;
}
