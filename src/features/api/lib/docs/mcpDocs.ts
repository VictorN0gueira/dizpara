import type { DocSection } from '../apiDocs.types'
import { MCP_BASE_URL, MCP_TOKEN_PLACEHOLDER } from '../apiConstants'

const CLAUDE_CODE_CMD = `claude mcp add --transport http dizpara ${MCP_BASE_URL} --header "Authorization: Bearer ${MCP_TOKEN_PLACEHOLDER}"`

const CURSOR_JSON = JSON.stringify(
  { mcpServers: { dizpara: { url: MCP_BASE_URL, headers: { Authorization: `Bearer ${MCP_TOKEN_PLACEHOLDER}` } } } },
  null,
  2,
)

export const MCP_SECTION: DocSection = {
  id: 'mcp',
  title: 'Servidor MCP',
  summary: 'Conectar um assistente de IA (Claude, Cursor, ChatGPT, n8n) direto via tools, sem código',
  keywords: ['mcp', 'model context protocol', 'ia', 'assistente', 'claude', 'cursor', 'chatgpt', 'tool', 'oauth'],
  blocks: [
    {
      type: 'p',
      text: `Além desta API REST, o DizPara expõe um servidor MCP (Model Context Protocol) em \`${MCP_BASE_URL}\` para que um assistente de IA opere a conta diretamente, chamando **tools** em vez de rotas HTTP. Cada tool é a mesma rota desta API, chamada pelo mesmo handler — a mesma cota, o mesmo limite de plano e o mesmo escopo, nunca um motor paralelo.`,
    },
    {
      type: 'callout',
      tone: 'tip',
      text: 'Gerencie conexões MCP na aba MCP (API e Integrações → MCP): criar, revogar, ligar/desligar para a organização.',
    },
    { type: 'h3', text: 'Como conectar' },
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Claude Code',
          blocks: [{ type: 'code', language: 'bash', title: 'Terminal', code: CLAUDE_CODE_CMD }],
        },
        {
          label: 'Cursor / VS Code',
          blocks: [
            { type: 'p', text: 'Cole no arquivo de configuração MCP do cliente (ex.: `.cursor/mcp.json`).' },
            { type: 'code', language: 'json', title: 'mcp.json', code: CURSOR_JSON },
          ],
        },
        {
          label: 'Claude.ai, ChatGPT',
          blocks: [
            {
              type: 'p',
              text: 'Esses clientes descobrem o servidor sozinhos (OAuth 2.1 com DCR e PKCE) e levam você a uma tela de consentimento para aprovar os escopos — sem copiar nenhum token.',
            },
          ],
        },
      ],
    },
    { type: 'h3', text: 'Tools, escopos e cotas' },
    {
      type: 'list',
      items: [
        'Cada tool exige o mesmo escopo da rota de API equivalente (ver seção **Autenticação**) — uma conexão MCP escolhe os escopos no mesmo seletor usado pelos tokens de API.',
        'Tools de leitura em massa de leads exigem `leads:read` **e** a permissão "Exportar leads" do dono da conexão, igual à API REST.',
        'Rate limit e cota mensal são os **mesmos** da API — uma tool que gasta cota (capturar leads, disparar campanha) consome a mesma cota mostrada em **Conta e cotas**.',
      ],
    },
    {
      type: 'table',
      headers: ['Plano', 'Conexões MCP'],
      rows: [
        ['Básico', '—'],
        ['Starter', '1'],
        ['Pro', '3'],
        ['Business', '10'],
      ],
    },
    {
      type: 'callout',
      tone: 'info',
      text: 'Ao conectar um assistente de IA de terceiro, os dados que as tools devolvem trafegam para esse provedor — escolha os escopos com essa consciência.',
    },
  ],
}
