import { MCP_BASE_URL } from '../../lib/apiConstants'
import { CodeBlock } from '../CodeBlock'
import { Callout } from '../Callout'

interface McpConnectInstructionsProps {
  /** Token real (no modal "conexão criada") ou o placeholder (na aba, antes de criar). */
  token: string
}

/**
 * Snippets por cliente (Claude Code, Cursor/VS Code, n8n) usando Bearer direto -- nenhum
 * precisa do fluxo OAuth 2.1 (esse é só pra quem conecta via um app de terceiro como
 * Claude.ai/ChatGPT, que descobre o servidor por .well-known). A URL pública (mcp.dizpara.com)
 * ainda não está ativa (Fase 8, Cloudflare) -- o aviso é mostrado sempre, não só uma vez,
 * porque a pessoa pode copiar este bloco meses depois de a conexão já existir.
 */
export function McpConnectInstructions({ token }: McpConnectInstructionsProps) {
  const claudeCodeCmd = `claude mcp add --transport http dizpara ${MCP_BASE_URL} --header "Authorization: Bearer ${token}"`
  const cursorJson = JSON.stringify(
    { mcpServers: { dizpara: { url: MCP_BASE_URL, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2,
  )

  return (
    <div className="space-y-4">
      <Callout tone="warning">
        A URL pública <code className="font-mono">{MCP_BASE_URL}</code> ainda está em configuração (infraestrutura de rede). Até lá, nenhum cliente externo (fora deste app) consegue se conectar de verdade — guarde o token e repita esta conexão quando estiver no ar.
      </Callout>
      <div className="space-y-2">
        <p className="text-sm font-semibold">Claude Code</p>
        <CodeBlock title="Terminal" language="bash" code={claudeCodeCmd} maxHeightClass="max-h-32" />
      </div>
      <div className="space-y-2">
        <p className="text-sm font-semibold">Cursor / VS Code (Continue, Cline, etc.)</p>
        <p className="text-xs text-muted-foreground">Cole no arquivo de configuração MCP do cliente (ex.: <code className="font-mono">.cursor/mcp.json</code>).</p>
        <CodeBlock title="mcp.json" language="json" code={cursorJson} maxHeightClass="max-h-40" />
      </div>
      <div className="rounded-xl border bg-muted/40 p-3 text-xs leading-relaxed">
        <p className="mb-1 font-bold">No n8n</p>
        <p className="text-muted-foreground">
          Nó <strong className="text-foreground">MCP Client</strong> (ou HTTP Request, se o seu n8n não tiver o nó dedicado) → Server URL <code className="font-mono">{MCP_BASE_URL}</code> → Authentication: Header Auth → Name <code className="font-mono">Authorization</code>, Value <code className="font-mono">Bearer</code> + espaço + o token.
        </p>
      </div>
      <div className="rounded-xl border bg-muted/40 p-3 text-xs leading-relaxed">
        <p className="mb-1 font-bold">Claude.ai, ChatGPT e outros apps com login</p>
        <p className="text-muted-foreground">
          Esses conectam por OAuth (você aprova direto na tela deles, sem copiar token nenhum) — não usam esta conexão. Também depende da mesma configuração de rede acima.
        </p>
      </div>
    </div>
  )
}
