import classNames from '~/lib/classNames'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useRef, type ReactNode } from 'react'
import { ChatMessage } from '../../../types/chat'
import CopyButton from './CopyButton'

export interface ChatMessageBubbleProps {
  message: ChatMessage
  // Offered on the latest answer when it was cut off at the length limit.
  onContinue?: () => void
}

// A fenced code block with its own Copy button. The text is read from the DOM at
// click time, so it is exactly what the user sees.
function CodeBlock({ children }: { children?: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null)
  return (
    <div className="relative group my-2">
      <pre ref={preRef} className="m-0 bg-transparent p-0">
        {children}
      </pre>
      <CopyButton
        getText={() => (preRef.current?.textContent ?? '').replace(/\n$/, '')}
        className="absolute top-1.5 right-1.5 bg-gray-700/80 text-gray-100 hover:bg-gray-600"
      />
    </div>
  )
}

export default function ChatMessageBubble({ message, onContinue }: ChatMessageBubbleProps) {
  return (
    <div
      className={classNames(
        'max-w-[70%] rounded-lg px-4 py-3',
        message.role === 'user' ? 'bg-desert-green text-white' : 'bg-surface-secondary text-text-primary'
      )}
    >
      {message.images && message.images.length > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          {message.images.map((image) => (
            <img
              key={image.id}
              src={image.previewUrl}
              alt={image.name}
              className="max-h-64 w-full rounded-md bg-surface-primary/20 object-contain"
            />
          ))}
        </div>
      )}
      {message.isThinking && message.thinking && (
        <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-amber-700">
            <span>Reasoning</span>
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse inline-block" />
          </div>
          <div className="prose prose-xs max-w-none text-amber-900/80 max-h-32 overflow-y-auto">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.thinking}</ReactMarkdown>
          </div>
        </div>
      )}
      {!message.isThinking && message.thinking && (
        <details className="mb-3 rounded border border-border-subtle bg-surface-secondary text-xs">
          <summary className="cursor-pointer px-3 py-2 font-medium text-text-muted hover:text-text-primary select-none">
            {message.thinkingDuration !== undefined
              ? `Thought for ${message.thinkingDuration}s`
              : 'Reasoning'}
          </summary>
          <div className="px-3 pb-3 prose prose-xs max-w-none text-text-secondary max-h-48 overflow-y-auto border-t border-border-subtle pt-2">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.thinking}</ReactMarkdown>
          </div>
        </details>
      )}
      <div
        className={classNames(
          'break-words',
          message.role === 'assistant' ? 'prose prose-sm max-w-none' : 'whitespace-pre-wrap'
        )}
      >
        {message.role === 'assistant' ? (
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              code: ({ node, className, children, ...props }: any) => {
                const isInline = !className?.includes('language-')
                if (isInline) {
                  return (
                    <code
                      className="bg-gray-800 text-gray-100 px-2 py-0.5 rounded font-mono text-sm"
                      {...props}
                    >
                      {children}
                    </code>
                  )
                }
                return (
                  <code
                    className="block bg-gray-800 text-gray-100 p-3 rounded-lg overflow-x-auto font-mono text-sm my-2"
                    {...props}
                  >
                    {children}
                  </code>
                )
              },
              // Stable reference: an inline arrow remounts the block (and its Copy button) on every render.
              pre: CodeBlock,
              p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
              ul: ({ children }) => <ul className="list-disc pl-5 mb-2">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal pl-5 mb-2">{children}</ol>,
              li: ({ children }) => <li className="mb-1">{children}</li>,
              h1: ({ children }) => <h1 className="text-xl font-bold mb-2">{children}</h1>,
              h2: ({ children }) => <h2 className="text-lg font-bold mb-2">{children}</h2>,
              h3: ({ children }) => <h3 className="text-base font-bold mb-2">{children}</h3>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-4 border-border-default pl-4 italic my-2">
                  {children}
                </blockquote>
              ),
              a: ({ children, href }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-desert-green underline hover:text-desert-green/80"
                >
                  {children}
                </a>
              ),
            }}
          >
            {message.content}
          </ReactMarkdown>
        ) : (
          message.content
        )}
        {message.isStreaming && (
          <span className="inline-block w-2 h-4 ml-1 bg-current animate-pulse" />
        )}
      </div>
      {message.role === 'assistant' && message.truncated && !message.isStreaming && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-xs text-text-secondary">
          <span>This answer hit the length limit and was cut off.</span>
          {onContinue && (
            <button
              type="button"
              onClick={onContinue}
              className="rounded border border-border-default px-2 py-0.5 font-medium text-desert-green hover:bg-surface-primary focus:outline-none focus:ring-2 focus:ring-desert-green"
            >
              Continue
            </button>
          )}
        </div>
      )}
      {message.role === 'assistant' && message.stopped && !message.truncated && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-xs text-text-secondary">
          <span>You stopped this answer.</span>
          {onContinue && (
            <button
              type="button"
              onClick={onContinue}
              className="rounded border border-border-default px-2 py-0.5 font-medium text-desert-green hover:bg-surface-primary focus:outline-none focus:ring-2 focus:ring-desert-green"
            >
              Continue
            </button>
          )}
        </div>
      )}
      {message.role === 'assistant' && message.sources && message.sources.length > 0 && (
        <div className="mt-3 border-t border-border-subtle pt-2 text-xs text-text-primary">
          <div className="mb-1 font-medium">Sources</div>
          <ul className="space-y-0.5">
            {message.sources.map((src, idx) => (
              <li key={idx}>
                {src.title}
                {src.date && <span className="text-text-secondary"> ({src.date})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div
        className={classNames(
          'text-xs mt-2 flex items-center gap-2',
          message.role === 'user' ? 'text-white/70' : 'text-text-muted'
        )}
      >
        {message.timestamp.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })}
        {/* Copies the answer as markdown: no Sources, timestamp or reasoning. */}
        {message.role === 'assistant' && !message.isStreaming && message.content.trim() && (
          <CopyButton
            getText={() => message.content}
            className="text-text-muted hover:text-text-primary hover:bg-surface-primary"
          />
        )}
      </div>
    </div>
  )
}
