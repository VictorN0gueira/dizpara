import { Fragment, useId, useState } from 'react'
import { cn } from '@/shared/lib/utils'
import type { DocBlock } from '../../lib/apiDocs.types'
import { Callout } from '../Callout'
import { CodeBlock } from '../CodeBlock'
import { panelId, tabId } from '../../lib/tabIds'
import { SegmentedTabs } from '../SegmentedTabs'

const INLINE_PATTERN = /(`[^`]+`|\*\*[^*]+\*\*)/g

/**
 * Marcação inline mínima (`código` e **negrito**) convertida em elementos React.
 * Tudo vira nó de texto: não existe caminho para HTML cru nem dangerouslySetInnerHTML.
 */
export function InlineText({ text }: { text: string }) {
  const parts = text.split(INLINE_PATTERN).filter((part) => part !== '')
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={index}
              className="rounded-md border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[0.8em] text-foreground"
            >
              {part.slice(1, -1)}
            </code>
          )
        }
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return <strong key={index} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>
        }
        return <Fragment key={index}>{part}</Fragment>
      })}
    </>
  )
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="my-3 space-y-2.5">
      {items.map((item, index) => (
        <li key={index} className="flex gap-3 text-sm leading-relaxed">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-navy text-xs font-bold text-white dark:bg-brand-blue"
          >
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 pt-0.5"><InlineText text={item} /></span>
        </li>
      ))}
    </ol>
  )
}

function DocTable({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <div className="my-3 overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[28rem] border-collapse text-left text-sm">
        <thead>
          <tr className="bg-muted/60">
            {headers.map((header) => (
              <th key={header} scope="col" className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t align-top">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className={cn('px-3 py-2 leading-relaxed', cellIndex === 0 && 'whitespace-nowrap font-medium')}>
                  <InlineText text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DocTabs({ tabs }: { tabs: Array<{ label: string; blocks: DocBlock[] }> }) {
  const idBase = useId()
  const [active, setActive] = useState(0)
  const items = tabs.map((tab, index) => ({ id: String(index), label: tab.label }))
  const current = tabs[active] ?? tabs[0]
  return (
    <div className="my-4 space-y-3">
      <SegmentedTabs items={items} value={String(active)} onChange={(id) => setActive(Number(id))} idBase={idBase} ariaLabel="Exemplos por ferramenta" size="sm" />
      <div role="tabpanel" id={panelId(idBase, String(active))} aria-labelledby={tabId(idBase, String(active))}>
        <DocBlocks blocks={current.blocks} />
      </div>
    </div>
  )
}

function renderBlock(block: DocBlock) {
  switch (block.type) {
    case 'p':
      return <p className="my-3 text-sm leading-relaxed text-foreground/90"><InlineText text={block.text} /></p>
    case 'h3':
      return <h3 className="mb-1 mt-7 text-base font-bold">{block.text}</h3>
    case 'list':
      return (
        <ul className="my-3 list-disc space-y-2 pl-5 text-sm leading-relaxed marker:text-brand-cyan">
          {block.items.map((item, index) => <li key={index}><InlineText text={item} /></li>)}
        </ul>
      )
    case 'steps':
      return <Steps items={block.items} />
    case 'code':
      return <CodeBlock className="my-3" code={block.code} title={block.title} language={block.language} />
    case 'callout':
      return <Callout tone={block.tone} className="my-3"><InlineText text={block.text} /></Callout>
    case 'table':
      return <DocTable headers={block.headers} rows={block.rows} />
    case 'tabs':
      return <DocTabs tabs={block.tabs} />
  }
}

export function DocBlocks({ blocks }: { blocks: readonly DocBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => <Fragment key={index}>{renderBlock(block)}</Fragment>)}
    </>
  )
}
