# n8n-nodes-dizpara

Nós do [N8N](https://n8n.io) para a **API pública do DizPara** (`https://api.dizpara.com/v1`): leads, busca no Google Maps, campanhas e um gatilho de webhooks assinados.

> Pacote **privado** (`private: true`, `UNLICENSED`): ainda não foi publicado no npm nem em repositório público. Publicar é decisão do dono do produto.

## O que tem

| Nó | O que faz |
|---|---|
| **DizPara** | **Conta**: dados da organização e cotas. **Lead**: criar, buscar, listar (com filtros e paginação), atualizar, excluir, mover de etapa, adicionar tags. **Busca de Leads**: captura no Google Maps (gasta a cota mensal). **Campanha**: listar, disparar, pausar, retomar. |
| **DizPara Trigger** | Cria um endpoint de webhook na sua conta ao ativar o workflow e o apaga ao desativar. Eventos: `lead.created`, `lead.updated`, `lead.status_changed`, `message.received`, `campaign.completed`, `form.submitted`. |

## Credencial

1. No DizPara: **API e Integrações → Tokens → Novo token**. Marque só os escopos que o workflow usa (menor privilégio) e defina validade. Copie o token na hora (`dzp_live_…`): ele não é mostrado de novo.
2. No N8N: **Credentials → DizPara API** → cole o token. A URL base já vem preenchida (`https://api.dizpara.com/v1`, só https).

O token fica criptografado no N8N e o nó não o coloca em itens de saída, em mensagens de erro nem em URL; ele só viaja no cabeçalho `Authorization`, injetado pela credencial. (Não ative o log detalhado de requisições HTTP do N8N em produção: ele imprime cabeçalhos.)

| Operação | Escopo do token | Também exige do dono do token |
|---|---|---|
| Lead: buscar / listar | `leads:read` | listar em massa: permissão "Exportar leads" |
| Lead: criar / adicionar tags | `leads:write` | — |
| Lead: atualizar | `leads:write` (+ `pipeline:write` se mudar a Etapa do Funil) | — |
| Lead: excluir | `leads:delete` | permissão "Excluir leads" |
| Lead: mover de etapa | `pipeline:write` | permissão "Pipeline" |
| Busca de Leads (Google Maps) | `leads:capture` | — |
| Campanha: listar | `campaigns:read` | permissão "Campanhas" |
| Campanha: disparar / pausar / retomar | `campaigns:send` | papel owner ou admin |
| Gatilho de webhook | `webhooks:manage` (+ `leads:read` para eventos com dados de pessoas ou para trocar a URL) | papel owner ou admin; "Exportar leads" para eventos com dados de pessoas |

**Atenção ao Atualizar:** `Tags` e `Notas` **substituem** o valor inteiro. Para acrescentar tags sem apagar as existentes, use **Adicionar Tags**.

## Cota e idempotência

**Buscar no Google Maps** e **Disparar campanha** gastam cota do plano (e **Criar lead** ocupa uma vaga da base). O nó envia um `Idempotency-Key` **estável** por execução, passada do nó (`$runIndex`, para o *Loop Over Items*) e item, então um *Retry on Fail* do N8N reenvia a mesma chave e a API **não cobra de novo** quando a primeira tentativa já tinha dado certo. Só respostas de sucesso ficam guardadas por 24 h: depois de um erro a chave é liberada e a nova tentativa executa de verdade. Se a resposta for `202 processing`, a operação segue em segundo plano: não repita a chamada.

## Gatilho de webhook: o que acontece por baixo

- A URL do webhook do N8N precisa ser **https e pública**. Em desenvolvimento, exponha o N8N por um túnel e configure `WEBHOOK_URL`.
- O segredo `whsec_…` é mostrado **uma única vez** pelo DizPara; o nó o guarda nos dados estáticos do workflow e confere a assinatura `X-DizPara-Signature` de **toda** entrega (HMAC-SHA256 com a string inteira `whsec_…` como chave, tolerância de 5 minutos). Entrega sem assinatura válida é recusada com 401 e não inicia o workflow.
- O mesmo evento pode chegar mais de uma vez (entrega *pelo menos uma vez*): por padrão o nó descarta repetidos pelo `id` do evento. O **Reenviar** do DizPara usa o mesmo `id`, então, para reprocessar um evento que falhou no workflow, desligue **Ignorar Eventos Repetidos**.
- "Escutar evento de teste" usa um endpoint **separado** do de produção (o nó decide pelo modo de execução do N8N); os dois ocupam uma vaga do plano enquanto existirem (Básico 1 · Starter 3 · Pro 10 · Business 25). Se o N8N cair com o teste aberto, ou o token for revogado antes de desativar o workflow, o endpoint pode ficar órfão: apague-o em **API e Integrações → Webhooks**.
- O segredo `whsec_…` fica nos **dados estáticos do workflow**, que NÃO têm a proteção das credenciais. Quem exporta o workflow (`n8n export:workflow`) ou o banco do N8N leva o segredo junto; **não importe esse export em outra instância com o mesmo token** (o nó acharia o endpoint de produção pelo id e apontaria a URL dele para o ambiente novo). Para duplicar um workflow, crie o gatilho de novo.

## Desenvolvimento

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # compila para dist/ e copia os ícones
```

Os testes da lógica pura (`lib/api.ts`, `lib/signature.ts`) rodam junto com a suíte do repositório principal (`pnpm test` na raiz, pasta `integrations/`).

Contrato de referência: [`docs/api/README.md`](../../docs/api/README.md), [`docs/api/webhooks.md`](../../docs/api/webhooks.md) e `docs/api/openapi.json`.
