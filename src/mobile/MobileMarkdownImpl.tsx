import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function MobileMarkdownImpl({ text, externalLinks }: { text: string; externalLinks: boolean }) {
  return <ReactMarkdown
    remarkPlugins={[remarkGfm]}
    components={externalLinks ? { a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> } : undefined}
  >{text}</ReactMarkdown>;
}
