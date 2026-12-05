import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
export function MarkdownPreview({ text }: { text: string }) {
  return (
    <article className="markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]}>
        {text}
      </Markdown>
    </article>
  )
}
