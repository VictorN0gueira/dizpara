// GERADO por src/features/api/lib/mcpTools.ts a partir de RESOURCE_DOCS
// (src/features/api/lib/reference/*) -- não editar à mão. Mudou a referência? Regenere com:
//   UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts
//
// Self-contained: sem imports de src/ (Deno não enxerga esse diretório a partir das Edge
// Functions). A interface McpToolDef abaixo é uma CÓPIA da definida em mcpTools.ts.

export interface McpToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  category: 'read' | 'write' | 'action' | 'danger' | 'admin'
  scope: string | null
  rateClass: 'read' | 'write' | 'send'
  idempotency: 'none' | 'optional' | 'required'
  method: string
  path: string
  pathParams: string[]
  queryParams: string[]
  bodyParams: string[]
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    "name": "dizpara_me_get",
    "description": "Dados do token, da organização, cotas restantes e limites de uso",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": null,
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/me",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_analytics_summary",
    "description": "Métricas agregadas de campanhas, leads por dia/estado e distribuição de score (mesma contagem de leads de GET /leads)",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": "analytics:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/analytics/summary",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_leads_list",
    "description": "Lista os leads da organização (paginação por cursor, com filtros). Exige que o dono do token possa exportar leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Cursor da página seguinte: copie `meta.next_cursor` da resposta anterior. Cursor inventado ou alterado dá 400."
        },
        "status": {
          "type": "string",
          "description": "Só leads nesta etapa do funil: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` ou o código de uma etapa personalizada (veja GET /pipeline/stages). Sem este filtro vêm leads de todas as etapas."
        },
        "tag": {
          "type": "string",
          "description": "Só leads que têm esta tag (comparação exata, diferencia maiúsculas de minúsculas; uma tag por vez)."
        },
        "source": {
          "type": "string",
          "description": "Só leads desta origem, como `google_maps` (busca no Google Maps) ou `api` (criado pela API). Aceita letras minúsculas, números e `_`."
        },
        "q": {
          "type": "string",
          "description": "Busca por trecho no nome, e-mail ou telefone, sem diferenciar maiúsculas (1 a 100 caracteres). Vírgulas, parênteses, aspas e asteriscos são ignorados; se só sobrarem esses caracteres, dá 400. Com 4 dígitos ou mais, também compara só os números do telefone."
        },
        "assigned_to": {
          "type": "string",
          "format": "uuid",
          "description": "Só leads atribuídos a este usuário (ID do responsável)."
        },
        "is_favorite": {
          "type": "boolean",
          "description": "`true` = só os leads que o dono do token favoritou; `false` = só os que ele NÃO favoritou. Favorito é por usuário. Quem tem mais de 150 favoritos não consegue usar este filtro (422)."
        },
        "whatsapp_valid": {
          "type": "boolean",
          "description": "`true` = só leads cujo número já foi validado como WhatsApp; `false` = só os validados como NÃO sendo WhatsApp. Leads ainda não validados não aparecem em nenhum dos dois casos."
        },
        "created_after": {
          "type": "string",
          "format": "date-time",
          "description": "Só leads criados a partir desta data e hora (inclusive). ISO 8601 com hora, ex.: `2026-10-01T00:00:00Z` (só a data, como `2026-10-01`, é recusada)."
        },
        "created_before": {
          "type": "string",
          "format": "date-time",
          "description": "Só leads criados antes desta data e hora (exclusive). Usar `created_after` e `created_before` juntos serve para sincronizar por janelas sem repetir nem perder o lead da fronteira."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "leads:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/leads",
    "pathParams": [],
    "queryParams": [
      "limit",
      "cursor",
      "status",
      "tag",
      "source",
      "q",
      "assigned_to",
      "is_favorite",
      "whatsapp_valid",
      "created_after",
      "created_before"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_leads_get",
    "description": "Detalhe de um lead",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "leads:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/leads/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_leads_create",
    "description": "Cria um lead manualmente (conta na base de leads do plano; bloqueia duplicata por telefone/site). Ocupa 1 vaga na base de leads do plano (limite do plano; confira o saldo em `quotas.leads_storage` de GET /me). Não consome a cota mensal de captura.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome do lead ou da empresa (1 a 200 caracteres)."
        },
        "email": {
          "type": [
            "string",
            "null"
          ],
          "description": "E-mail válido (até 254 caracteres). `null` ou `\"\"` deixa o campo vazio."
        },
        "phone": {
          "type": [
            "string",
            "null"
          ],
          "description": "Telefone com 8 a 15 dígitos (até 30 caracteres; aceita `+`, espaços, parênteses, pontos e hífen), ex.: `5581999990001`. É guardado como você enviou; a checagem de duplicata compara só os dígitos."
        },
        "category": {
          "type": [
            "string",
            "null"
          ],
          "description": "Segmento ou categoria do negócio (até 100 caracteres)."
        },
        "address": {
          "type": [
            "string",
            "null"
          ],
          "description": "Endereço (até 300 caracteres)."
        },
        "city": {
          "type": [
            "string",
            "null"
          ],
          "description": "Cidade (até 100 caracteres)."
        },
        "state": {
          "type": [
            "string",
            "null"
          ],
          "description": "Sigla do estado com 2 letras, ex.: `PE`. É guardada em maiúsculas."
        },
        "website": {
          "type": [
            "string",
            "null"
          ],
          "description": "Site, com `http://` ou `https://` (até 500 caracteres, sem usuário e senha)."
        },
        "rating": {
          "type": [
            "number",
            "null"
          ],
          "description": "Nota de 0 a 5, com no máximo 1 casa decimal (por exemplo, `4.7`, a avaliação do negócio no Google). Mais casas decimais dão 400."
        },
        "cnpj": {
          "type": [
            "string",
            "null"
          ],
          "description": "CNPJ com 14 dígitos, com ou sem máscara. É guardado no formato `00.000.000/0001-00`."
        },
        "status": {
          "type": "string",
          "description": "Etapa inicial do funil: `novo` (padrão), `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa (veja GET /pipeline/stages)."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Lista de tags (até 50; cada uma com 1 a 50 caracteres e sem vírgula). Repetidas, ignorando maiúsculas e minúsculas, são unificadas."
        },
        "notes": {
          "type": [
            "string",
            "null"
          ],
          "description": "Anotação inicial (até 2.000 caracteres). Para acrescentar notas depois, use POST /leads/:id/notes."
        },
        "custom_fields": {
          "type": "object",
          "description": "Campos personalizados da organização, como `{ \"chave\": valor }` (até 8.192 caracteres de JSON). A chave precisa estar cadastrada e o valor segue o tipo do campo: texto (até 1.000 caracteres), número, data `AAAA-MM-DD`, verdadeiro/falso ou uma das opções de uma lista."
        },
        "assigned_to": {
          "type": [
            "string",
            "null"
          ],
          "description": "ID do usuário responsável (precisa ser da sua organização). Se o dono do token é vendedor, só pode atribuir a si mesmo um lead sem responsável."
        }
      },
      "required": [
        "name"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/leads",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "email",
      "phone",
      "category",
      "address",
      "city",
      "state",
      "website",
      "rating",
      "cnpj",
      "status",
      "tags",
      "notes",
      "custom_fields",
      "assigned_to"
    ]
  },
  {
    "name": "dizpara_leads_update",
    "description": "Atualiza parcialmente um lead (só os campos enviados; custom_fields faz merge)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "name": {
          "type": "string",
          "description": "Novo nome do lead ou da empresa (1 a 200 caracteres)."
        },
        "email": {
          "type": [
            "string",
            "null"
          ],
          "description": "E-mail válido (até 254 caracteres). `null` ou `\"\"` deixa o campo vazio."
        },
        "phone": {
          "type": [
            "string",
            "null"
          ],
          "description": "Telefone com 8 a 15 dígitos (até 30 caracteres; aceita `+`, espaços, parênteses, pontos e hífen), ex.: `5581999990001`. É guardado como você enviou; a checagem de duplicata compara só os dígitos."
        },
        "category": {
          "type": [
            "string",
            "null"
          ],
          "description": "Segmento ou categoria do negócio (até 100 caracteres)."
        },
        "address": {
          "type": [
            "string",
            "null"
          ],
          "description": "Endereço (até 300 caracteres)."
        },
        "city": {
          "type": [
            "string",
            "null"
          ],
          "description": "Cidade (até 100 caracteres)."
        },
        "state": {
          "type": [
            "string",
            "null"
          ],
          "description": "Sigla do estado com 2 letras, ex.: `PE`. É guardada em maiúsculas."
        },
        "website": {
          "type": [
            "string",
            "null"
          ],
          "description": "Site, com `http://` ou `https://` (até 500 caracteres, sem usuário e senha)."
        },
        "rating": {
          "type": [
            "number",
            "null"
          ],
          "description": "Nota de 0 a 5, com no máximo 1 casa decimal (por exemplo, `4.7`, a avaliação do negócio no Google). Mais casas decimais dão 400."
        },
        "cnpj": {
          "type": [
            "string",
            "null"
          ],
          "description": "CNPJ com 14 dígitos, com ou sem máscara. É guardado no formato `00.000.000/0001-00`."
        },
        "status": {
          "type": "string",
          "description": "Nova etapa do funil: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa (veja GET /pipeline/stages). Mudar a etapa dispara a automação \"lead mudou de etapa\" e o webhook `lead.status_changed`."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Lista de tags (até 50; cada uma com 1 a 50 caracteres e sem vírgula). **Substitui** todas as tags atuais; para mexer em uma só, use as rotas de tags. Tags novas disparam a automação \"tag adicionada\"."
        },
        "notes": {
          "type": [
            "string",
            "null"
          ],
          "description": "Texto das anotações (até 2.000 caracteres). **Substitui** todo o campo; para acrescentar uma nota sem apagar as anteriores, use POST /leads/:id/notes."
        },
        "custom_fields": {
          "type": "object",
          "description": "Campos personalizados da organização, como `{ \"chave\": valor }` (até 8.192 caracteres de JSON). A chave precisa estar cadastrada e o valor segue o tipo do campo: texto (até 1.000 caracteres), número, data `AAAA-MM-DD`, verdadeiro/falso ou uma das opções de uma lista. O envio faz **merge** com o que já existe: só as chaves enviadas mudam, e `null` ou `\"\"` remove a chave."
        },
        "assigned_to": {
          "type": [
            "string",
            "null"
          ],
          "description": "ID do usuário responsável (precisa ser da sua organização). `null` remove o responsável. Se o dono do token é vendedor, só pode atribuir a si mesmo um lead sem responsável."
        },
        "is_favorite": {
          "type": "boolean",
          "description": "Marca (`true`) ou desmarca (`false`) o lead como favorito do dono do token. Cada usuário tem os seus favoritos."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/leads/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "name",
      "email",
      "phone",
      "category",
      "address",
      "city",
      "state",
      "website",
      "rating",
      "cnpj",
      "status",
      "tags",
      "notes",
      "custom_fields",
      "assigned_to",
      "is_favorite"
    ]
  },
  {
    "name": "dizpara_leads_delete",
    "description": "Exclui definitivamente um lead (devolve a vaga na base do plano)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "danger",
    "scope": "leads:delete",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/leads/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_leads_add_note",
    "description": "Acrescenta uma nota (com data e hora) ao lead, sem apagar as anteriores",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "text": {
          "type": "string",
          "description": "Texto da nota (1 a 2.000 caracteres). A data e a hora são colocadas na frente automaticamente."
        }
      },
      "required": [
        "id",
        "text"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/leads/:id/notes",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "text"
    ]
  },
  {
    "name": "dizpara_leads_set_score",
    "description": "Ajusta o score do lead: define um valor, aumenta ou diminui (sempre entre 0 e 100)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "operation": {
          "type": "string",
          "description": "O que fazer: `set` (define o score), `increment` (soma) ou `decrement` (subtrai)."
        },
        "delta": {
          "type": "integer",
          "description": "Número inteiro de 0 a 100. Em `set` é o novo score; em `increment`/`decrement` é a quantidade."
        }
      },
      "required": [
        "id",
        "operation",
        "delta"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/leads/:id/score",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "operation",
      "delta"
    ]
  },
  {
    "name": "dizpara_leads_add_tags",
    "description": "Adiciona uma tag ({ \"tag\": \"...\" }) ou várias ({ \"tags\": [...] }) ao lead",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "tag": {
          "type": "string",
          "description": "Uma tag (1 a 50 caracteres, sem vírgula). Obrigatório enviar `tag` ou `tags`."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "De 1 a 20 tags por chamada (cada uma com 1 a 50 caracteres, sem vírgula)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "POST",
    "path": "/leads/:id/tags",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "tag",
      "tags"
    ]
  },
  {
    "name": "dizpara_leads_replace_tags",
    "description": "Substitui TODAS as tags do lead pela lista enviada ({ \"tags\": [...] })",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Lista final de tags (até 50; cada uma com 1 a 50 caracteres, sem vírgula). Lista vazia remove todas as tags."
        }
      },
      "required": [
        "id",
        "tags"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PUT",
    "path": "/leads/:id/tags",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "tags"
    ]
  },
  {
    "name": "dizpara_leads_remove_tag",
    "description": "Remove uma tag do lead",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "tag": {
          "type": "string",
          "description": "A tag a remover, codificada para URL (até 50 caracteres), ex.: `recife`."
        }
      },
      "required": [
        "id",
        "tag"
      ]
    },
    "category": "write",
    "scope": "leads:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/leads/:id/tags/:tag",
    "pathParams": [
      "id",
      "tag"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_leads_move_stage",
    "description": "Move o lead para outra etapa do funil ({ \"status\": \"...\" }), como arrastar no Kanban",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead (o campo `id` devolvido pelas rotas de leads)."
        },
        "status": {
          "type": "string",
          "description": "Etapa de destino: `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` (só se a coluna Vendido estiver ativa no Kanban) ou o código de uma etapa personalizada ativa da organização (veja GET /pipeline/stages)."
        }
      },
      "required": [
        "id",
        "status"
      ]
    },
    "category": "write",
    "scope": "pipeline:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PUT",
    "path": "/leads/:id/stage",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "status"
    ]
  },
  {
    "name": "dizpara_lead_search_run",
    "description": "Busca leads no Google Maps e os salva na base (consome a cota mensal de captura, igual à tela de Busca). Gasta a cota mensal de captura de leads (primeiro a do plano, depois os pacotes extras): 1 captura por resultado analisado, até `max_results`. Resultados duplicados (já existentes na sua base) também contam, pois a consulta ao Google foi feita. A cota reservada que a busca não usa volta sozinha. Cada lead novo ainda ocupa 1 vaga na base de leads do plano. Repetir a mesma `Idempotency-Key` não cobra de novo; GET /me mostra o saldo em `quotas.lead_captures`.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "O que buscar, de 2 a 500 caracteres, ex.: `Dentista`. Para vários nichos, separe por vírgula (`Dentista, Academia`; até 10)."
        },
        "location": {
          "type": "string",
          "description": "Onde buscar, de 2 a 500 caracteres, ex.: `Recife - PE`. Vários locais separados por vírgula (até 10); cada combinação de nicho e local vira uma consulta ao Google, com teto de 30 consultas por busca."
        },
        "max_results": {
          "type": "integer",
          "description": "Máximo de resultados a analisar, de 1 a 500 (padrão 20). É também o teto de cota que a busca pode gastar. O Google pode devolver menos do que o pedido, principalmente em cidades pequenas ou nichos raros."
        }
      },
      "required": [
        "query",
        "location"
      ]
    },
    "category": "action",
    "scope": "leads:capture",
    "rateClass": "send",
    "idempotency": "required",
    "method": "POST",
    "path": "/leads/search",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "query",
      "location",
      "max_results"
    ]
  },
  {
    "name": "dizpara_campaigns_list",
    "description": "Lista as campanhas da organização (filtros: status, channel, campaign_type)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string",
          "description": "Filtra pelo status: `rascunho`, `agendada`, `enviando`, `concluida`, `pausada` ou `erro`."
        },
        "channel": {
          "type": "string",
          "description": "Filtra pelo canal: `email` ou `whatsapp`."
        },
        "campaign_type": {
          "type": "string",
          "description": "Filtra pelo tipo: `prospecting`, `marketing` ou `sequence` (sequência multicanal)."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "campaigns:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/campaigns",
    "pathParams": [],
    "queryParams": [
      "status",
      "channel",
      "campaign_type",
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_create",
    "description": "Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada. Só quando `dispatch:true` consegue de fato iniciar o envio (resposta 202): consome 1 vaga da cota mensal de campanhas de WhatsApp do plano, a MESMA vaga única de `POST /campaigns/:id/dispatch` (campanhas de e-mail, ou que ficam como rascunho ou agendada, não consomem nada na criação). Por isso `dispatch:true` também exige o header `Idempotency-Key` (400 `idempotency_key_required` sem ele) — e, pela tool MCP, isto hoje SEMPRE falha: o gateway MCP nunca preenche esse header para esta tool (idempotência \"optional\"), mesmo passando `_idempotency_key`. Para disparar via MCP, crie sem `dispatch` e chame em seguida a tool `dizpara_campaigns_dispatch`.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome da campanha (1 a 200 caracteres). Não aparece para os destinatários."
        },
        "channel": {
          "type": "string",
          "description": "Canal de envio: `whatsapp` ou `email`."
        },
        "lead_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "format": "uuid"
          },
          "description": "IDs dos leads destinatários (1 a 20.000 no corpo; IDs duplicados, inclusive variando maiúsculas/minúsculas, são unificados). Informe `lead_ids` OU `group_id`, nunca os dois nem nenhum. Um lead inexistente, de outra organização, apagado por LGPD, com status `descartado`, uma oportunidade do Radar ainda não aceita, ou sem o contato do canal escolhido (telefone para WhatsApp, e-mail para e-mail) é descartado da lista sem erro individual; se sobrar zero destinatários, a resposta é 422."
        },
        "group_id": {
          "type": "string",
          "format": "uuid",
          "description": "ID de um grupo de leads (`GET /groups`) a usar como público: os membros do grupo viram destinatários, com o MESMO filtro de `lead_ids` (descarta `descartado`, sem contato do canal etc. — nem todo membro do grupo necessariamente entra). Alternativa a `lead_ids` — informe só um dos dois."
        },
        "campaign_type": {
          "type": "string",
          "description": "`prospecting` ou `marketing` (padrão `prospecting`, igual ao wizard do app). `sequence` (sequência multicanal) não é aceito nesta rota."
        },
        "whatsapp_instance_id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da conexão de WhatsApp (`GET /whatsapp/instances`), só para `channel:\"whatsapp\"`. Se a organização tiver exatamente uma conexão com `status:\"connected\"`, pode ser omitido (é auto-selecionada); com 0 ou 2+ conexões, é obrigatório."
        },
        "email_config_id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da configuração de e-mail, só para `channel:\"email\"`. Não há rota para listar configurações de e-mail — descubra o `id` no app, em Conexões → E-mail. Se a organização tiver exatamente uma, pode ser omitido (é auto-selecionada); com 0 ou 2+, é obrigatório."
        },
        "whatsapp_template_id": {
          "type": "string",
          "format": "uuid",
          "description": "ID de um template de WhatsApp (`GET /templates`), só para `channel:\"whatsapp\"`. Sem `message_mode` informado, define o modo efetivo como `\"template\"`."
        },
        "message_mode": {
          "type": "string",
          "description": "`template` ou `free`, só para `channel:\"whatsapp\"` (sem `combined`, que depende de mensagem interativa e não é aceito nesta rota). Sem informar, o modo efetivo é `template` quando `whatsapp_template_id` foi enviado, senão `free`."
        },
        "template_bindings": {
          "type": "object",
          "description": "Valores das variáveis do template (posicionais `{{1}}`, `{{2}}`... ou nomeadas, conforme `parameter_format` do template — veja `GET /templates/:id`). Só relevante quando o modo efetivo é `template`."
        },
        "subject": {
          "type": "string",
          "description": "Assunto do e-mail (até 200 caracteres). Obrigatório para `channel:\"email\"`."
        },
        "body_text": {
          "type": "string",
          "description": "Texto da mensagem (até 4.096 caracteres; aceita variáveis do lead, como `{nome}`). Obrigatório para `channel:\"email\"` e, para WhatsApp, quando o modo efetivo é `free`."
        },
        "send_speed": {
          "type": "string",
          "description": "Ritmo de envio: `muito_lento`, `lento`, `medio` (padrão) ou `rapido`. Só vale para WhatsApp."
        },
        "daily_limit": {
          "type": [
            "integer",
            "null"
          ],
          "description": "Teto de mensagens por dia (1 a 9999). Padrão 100 quando omitido; `null` explícito remove o teto (omitir e enviar `null` não são a mesma coisa)."
        },
        "random_interval": {
          "type": "boolean",
          "description": "Varia aleatoriamente o intervalo entre envios (recomendado contra bloqueio). Padrão `true`."
        },
        "send_optout_footer": {
          "type": "boolean",
          "description": "Acrescenta o rodapé de descadastro (\"Responda PARAR para não receber mais\") ao fim da mensagem de WhatsApp. Padrão `true`."
        },
        "work_hours_start": {
          "type": [
            "string",
            "null"
          ],
          "description": "Início da janela de envio, formato `HH:MM` (ex.: `08:00`). Informe `work_hours_start` e `work_hours_end` juntos, ou nenhum dos dois (aplica o padrão `08:00`-`18:00`); `null` nos dois desliga a janela."
        },
        "work_hours_end": {
          "type": [
            "string",
            "null"
          ],
          "description": "Fim da janela de envio, formato `HH:MM` (ex.: `18:00`), sempre depois de `work_hours_start`. Veja as regras completas em `work_hours_start`."
        },
        "end_at": {
          "type": [
            "string",
            "null"
          ],
          "description": "Data e hora em que a campanha é encerrada automaticamente, mesmo com destinatários pendentes (ISO 8601). Sem teto por padrão."
        },
        "scheduled_at": {
          "type": [
            "string",
            "null"
          ],
          "description": "Agenda o disparo para esta data e hora (ISO 8601), em vez de criar como rascunho. Precisa ser uma data no FUTURO (uma data passada ou \"agora\" seria, na prática, um disparo imediato que contornaria a checagem de papel owner/admin e a exigência de Idempotency-Key de `dispatch:true` — o cron que dispara campanhas agendadas pega qualquer `agendada` com `scheduled_at` já vencido na próxima varredura, a cada ~5 minutos). Exige o escopo `campaigns:send` (como `dispatch:true`), mas não exige papel owner/admin. Não pode ser combinado com `dispatch:true`."
        },
        "dispatch": {
          "type": "boolean",
          "description": "Se `true`, dispara a campanha nesta mesma chamada (reaproveita exatamente as checagens e a ação de `POST /campaigns/:id/dispatch`). Exige o escopo `campaigns:send`, papel owner ou admin do dono do token, e o header `Idempotency-Key` (veja a ressalva sobre a tool MCP na descrição e no erro `idempotency_key_required` desta rota). Consome também o orçamento de limite de requisições da classe `send` (não só `write`, a classe desta rota) — para e-mail, que não tem cota de campanhas, esse é o único freio de ritmo de envio que existe. Padrão `false` (cria como rascunho, ou agendada se `scheduled_at` for enviado)."
        }
      },
      "required": [
        "name",
        "channel"
      ]
    },
    "category": "write",
    "scope": "campaigns:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/campaigns",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "channel",
      "lead_ids",
      "group_id",
      "campaign_type",
      "whatsapp_instance_id",
      "email_config_id",
      "whatsapp_template_id",
      "message_mode",
      "template_bindings",
      "subject",
      "body_text",
      "send_speed",
      "daily_limit",
      "random_interval",
      "send_optout_footer",
      "work_hours_start",
      "work_hours_end",
      "end_at",
      "scheduled_at",
      "dispatch"
    ]
  },
  {
    "name": "dizpara_campaigns_get",
    "description": "Detalhe de uma campanha, com conteúdo da mensagem e estatísticas de destinatários",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "campaigns:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/campaigns/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_recipients",
    "description": "Destinatários de uma campanha, paginados (filtros: status, step_id). Exige que o dono do token possa exportar leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        },
        "status": {
          "type": "string",
          "description": "Filtra pela situação do envio: `pendente`, `processando`, `enviado`, `falhou`, `pulado`, `abriu` ou `clicou`."
        },
        "step_id": {
          "type": "string",
          "format": "uuid",
          "description": "Só destinatários deste passo (use em campanhas de sequência)."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior. Omita na primeira página."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "campaigns:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/campaigns/:id/recipients",
    "pathParams": [
      "id"
    ],
    "queryParams": [
      "status",
      "step_id",
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_dispatch",
    "description": "Dispara uma campanha em rascunho (consome a cota de campanhas do plano, como no app). 1 vaga da cota mensal de campanhas WhatsApp do plano (usa primeiro o saldo do plano e depois as campanhas extras compradas), por campanha e não por mensagem. A vaga é reservada de forma idempotente: novos lotes, retomadas e repetições da mesma chamada não cobram de novo. Só campanhas de WhatsApp (ou sequências com pelo menos um passo de WhatsApp) consomem; campanhas de e-mail não. Valem também o limite diário e o aquecimento do número. Veja o saldo em `GET /me` (`quotas.whatsapp_campaigns`).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "action",
    "scope": "campaigns:send",
    "rateClass": "send",
    "idempotency": "required",
    "method": "POST",
    "path": "/campaigns/:id/dispatch",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_pause",
    "description": "Pausa uma campanha em envio ou agendada",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "action",
    "scope": "campaigns:send",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/campaigns/:id/pause",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_resume",
    "description": "Retoma uma campanha pausada de onde parou",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "action",
    "scope": "campaigns:send",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/campaigns/:id/resume",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_campaigns_restart",
    "description": "Reinicia do zero uma campanha concluída, pausada ou com erro (volta a rascunho; irreversível). Reiniciar em si não debita nada, mas zera a marca de campanha já contada: o próximo `dispatch` consome **uma nova vaga** da cota mensal de campanhas WhatsApp (`402 quota_exceeded` se a cota tiver acabado).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da campanha (o campo `id` devolvido por `GET /campaigns`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "action",
    "scope": "campaigns:send",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/campaigns/:id/restart",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_forms_list",
    "description": "Lista os formulários de captura da organização (filtro opcional active)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "active": {
          "type": "boolean",
          "description": "`true` lista só formulários ativos; `false`, só os inativos. Sem o parâmetro, vêm todos."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "forms:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/forms",
    "pathParams": [],
    "queryParams": [
      "active",
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_forms_get",
    "description": "Detalhe de um formulário, com campos e contador de envios",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do formulário (campo `id` devolvido por `GET /forms`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "forms:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/forms/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_forms_create",
    "description": "Cria um formulário de captura (respeita o limite de formulários do plano). Conta no limite de formulários do plano: Básico 1, Starter 5, Pro 25, Business sem limite.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "description": "Título do formulário, de 1 a 200 caracteres."
        },
        "slug": {
          "type": "string",
          "description": "Endereço do formulário: de 1 a 80 caracteres, só letras minúsculas, números e `-`. É único em toda a plataforma. Se omitido, é gerado (com um sufixo aleatório se já existir)."
        },
        "fields": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "description": "Lista de campos do formulário, de 1 a 30 itens (no `PATCH`, a lista enviada substitui a anterior inteira). Cada item tem: `key` (obrigatório; 1 a 50 caracteres, só letras, números, `_` e `-`; não pode repetir), `label` (obrigatório; texto exibido, até 300 caracteres), `type` (obrigatório; `text`, `email`, `phone`, `textarea`, `select`, `number`, `rating`, `multiple_choice`, `yes_no` ou `date`), `required` (true/false; padrão false), `options` (lista de 1 a 50 textos de até 200 caracteres, sem repetição; obrigatória em `select` e `multiple_choice`, proibida nos outros tipos; em `multiple_choice` nenhuma opção pode conter `|`), `placeholder` (até 300 caracteres), `description` (texto de ajuda, até 1.000), `scale` (só em `rating`: 5 = estrelas de 1 a 5, 10 = nota de 0 a 10), `multi_select` (true/false; só em `multiple_choice`) e `max_length` (só em `text` e `textarea`; até 5.000 e 20.000; sem ele, as respostas aceitam no máximo 255 e 2.000 caracteres). As chaves `name`, `email` e `phone` são reservadas: preenchem nome, e-mail e telefone do lead e exigem os tipos `text`, `email` e `phone`; os tipos `email` e `phone` só valem nessas chaves. As demais chaves viram campos personalizados do lead."
        },
        "subtitle": {
          "type": [
            "string",
            "null"
          ],
          "description": "Subtítulo exibido abaixo do título, até 200 caracteres. Texto vazio ou `null` remove."
        },
        "description": {
          "type": [
            "string",
            "null"
          ],
          "description": "Texto de apresentação da página, até 2.000 caracteres. Texto vazio ou `null` remove."
        },
        "theme_color": {
          "type": "string",
          "description": "Cor principal em hexadecimal, como `#0A0A93` (aceita 3, 6 ou 8 dígitos). Padrão `#0A0A93`."
        },
        "background_color": {
          "type": "string",
          "description": "Cor de fundo em hexadecimal, como `#F8F9FA`. Padrão `#F8F9FA`."
        },
        "button_text": {
          "type": "string",
          "description": "Texto do botão de envio, de 1 a 100 caracteres. Padrão `Enviar`."
        },
        "confirmation_message": {
          "type": "string",
          "description": "Mensagem exibida depois do envio, de 1 a 1.000 caracteres. Padrão `Obrigado! Entraremos em contato em breve.`"
        },
        "redirect_url": {
          "type": [
            "string",
            "null"
          ],
          "description": "Endereço `http://` ou `https://` (sem usuário e senha, até 2.048 caracteres) para onde o visitante vai após o envio. `null` remove o redirecionamento."
        },
        "layout": {
          "type": "string",
          "description": "`classic` (tudo numa página, o padrão) ou `step` (uma pergunta por vez)."
        },
        "active": {
          "type": "boolean",
          "description": "Se `false`, a página pública e o envio de respostas ficam desativados. Padrão `true`."
        }
      },
      "required": [
        "title"
      ]
    },
    "category": "write",
    "scope": "forms:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/forms",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "title",
      "slug",
      "fields",
      "subtitle",
      "description",
      "theme_color",
      "background_color",
      "button_text",
      "confirmation_message",
      "redirect_url",
      "layout",
      "active"
    ]
  },
  {
    "name": "dizpara_forms_update",
    "description": "Altera um formulário (título, slug, campos, aparência, ativo)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do formulário (campo `id` devolvido por `GET /forms`)."
        },
        "title": {
          "type": "string",
          "description": "Novo título, de 1 a 200 caracteres."
        },
        "slug": {
          "type": "string",
          "description": "Novo endereço: de 1 a 80 caracteres, só letras minúsculas, números e `-`. É único em toda a plataforma."
        },
        "fields": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "description": "Lista de campos do formulário, de 1 a 30 itens (no `PATCH`, a lista enviada substitui a anterior inteira). Cada item tem: `key` (obrigatório; 1 a 50 caracteres, só letras, números, `_` e `-`; não pode repetir), `label` (obrigatório; texto exibido, até 300 caracteres), `type` (obrigatório; `text`, `email`, `phone`, `textarea`, `select`, `number`, `rating`, `multiple_choice`, `yes_no` ou `date`), `required` (true/false; padrão false), `options` (lista de 1 a 50 textos de até 200 caracteres, sem repetição; obrigatória em `select` e `multiple_choice`, proibida nos outros tipos; em `multiple_choice` nenhuma opção pode conter `|`), `placeholder` (até 300 caracteres), `description` (texto de ajuda, até 1.000), `scale` (só em `rating`: 5 = estrelas de 1 a 5, 10 = nota de 0 a 10), `multi_select` (true/false; só em `multiple_choice`) e `max_length` (só em `text` e `textarea`; até 5.000 e 20.000; sem ele, as respostas aceitam no máximo 255 e 2.000 caracteres). As chaves `name`, `email` e `phone` são reservadas: preenchem nome, e-mail e telefone do lead e exigem os tipos `text`, `email` e `phone`; os tipos `email` e `phone` só valem nessas chaves. As demais chaves viram campos personalizados do lead."
        },
        "subtitle": {
          "type": [
            "string",
            "null"
          ],
          "description": "Subtítulo exibido abaixo do título, até 200 caracteres. Texto vazio ou `null` remove."
        },
        "description": {
          "type": [
            "string",
            "null"
          ],
          "description": "Texto de apresentação da página, até 2.000 caracteres. Texto vazio ou `null` remove."
        },
        "theme_color": {
          "type": "string",
          "description": "Cor principal em hexadecimal, como `#0A0A93` (aceita 3, 6 ou 8 dígitos). Padrão `#0A0A93`."
        },
        "background_color": {
          "type": "string",
          "description": "Cor de fundo em hexadecimal, como `#F8F9FA`. Padrão `#F8F9FA`."
        },
        "button_text": {
          "type": "string",
          "description": "Texto do botão de envio, de 1 a 100 caracteres. Padrão `Enviar`."
        },
        "confirmation_message": {
          "type": "string",
          "description": "Mensagem exibida depois do envio, de 1 a 1.000 caracteres. Padrão `Obrigado! Entraremos em contato em breve.`"
        },
        "redirect_url": {
          "type": [
            "string",
            "null"
          ],
          "description": "Endereço `http://` ou `https://` (sem usuário e senha, até 2.048 caracteres) para onde o visitante vai após o envio. `null` remove o redirecionamento."
        },
        "layout": {
          "type": "string",
          "description": "`classic` (tudo numa página, o padrão) ou `step` (uma pergunta por vez)."
        },
        "active": {
          "type": "boolean",
          "description": "Se `false`, a página pública e o envio de respostas ficam desativados. Padrão `true`."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "forms:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/forms/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "title",
      "slug",
      "fields",
      "subtitle",
      "description",
      "theme_color",
      "background_color",
      "button_text",
      "confirmation_message",
      "redirect_url",
      "layout",
      "active"
    ]
  },
  {
    "name": "dizpara_forms_delete",
    "description": "Exclui um formulário (owner/admin); os leads já capturados são mantidos",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do formulário (campo `id` devolvido por `GET /forms`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "forms:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/forms/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_forms_submissions_list",
    "description": "Respostas recebidas por um formulário (os leads gerados), mais recentes primeiro. Exige que o dono do token possa exportar leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do formulário (campo `id` devolvido por `GET /forms`)."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "forms:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/forms/:id/submissions",
    "pathParams": [
      "id"
    ],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_forms_submissions_create",
    "description": "Envia uma resposta ao formulário como se fosse o visitante (pelo mesmo caminho do formulário público). Cada lead novo ocupa 1 espaço na base de leads do plano; reenvio de um contato que já respondeu não ocupa. Não gasta a cota mensal de captura.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "slug": {
          "type": "string",
          "description": "Slug do formulário (campo `slug`, o mesmo de `/f/<slug>`), não o `id`."
        },
        "fields": {
          "type": "object",
          "description": "Respostas no formato `{ \"chave do campo\": \"resposta\" }`, de 1 a 30 chaves. Todo valor é TEXTO (até 20.000 caracteres), inclusive número e avaliação (`\"5\"`). Campo obrigatório vazio dá 400. Formato por tipo: `text`/`textarea` até o `max_length` do campo (padrão 255/2.000); `email` com e-mail válido (domínios descartáveis como mailinator.com são recusados); `phone` em qualquer formato brasileiro (vira 55 + DDD + número); `number` numérico (vírgula decimal vale); `select` exatamente uma das opções; `multiple_choice` opções separadas por `|` (até 20); `rating` inteiro de 1 a 5, ou de 0 a 10 se `scale` for 10; `yes_no` `sim` ou `não`; `date` no formato `AAAA-MM-DD`."
        },
        "consent_given": {
          "type": "boolean",
          "description": "Precisa ser `true`: você atesta que o titular aceitou o aviso de privacidade, como no formulário público (LGPD). Qualquer outro valor devolve 400."
        },
        "consent_notice_version": {
          "type": "string",
          "description": "Versão do aviso de privacidade que o titular aceitou, até 40 caracteres. Fica gravada no lead como prova do aceite."
        }
      },
      "required": [
        "slug",
        "fields",
        "consent_given"
      ]
    },
    "category": "action",
    "scope": "forms:submit",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/forms/:slug/submissions",
    "pathParams": [
      "slug"
    ],
    "queryParams": [],
    "bodyParams": [
      "fields",
      "consent_given",
      "consent_notice_version"
    ]
  },
  {
    "name": "dizpara_pipeline_stages_list",
    "description": "Etapas do funil da organização (sistema + customizadas), na ordem do Kanban",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": "pipeline:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/pipeline/stages",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_pipeline_summary_get",
    "description": "Quantidade de leads em cada etapa do funil (mesma contagem de GET /leads?status=; não conta leads anonimizados por LGPD)",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": "pipeline:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/pipeline/summary",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_automations_list",
    "description": "Lista as automações clássicas (gatilho+ação) da organização, paginado por cursor",
    "inputSchema": {
      "type": "object",
      "properties": {
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "automations:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/automations",
    "pathParams": [],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_automations_get",
    "description": "Detalhe de uma automação clássica (condições, ações e o espelho legado action_type/action_payload)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da automação (campo `id` devolvido por `GET /automations`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "automations:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/automations/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_automations_create",
    "description": "Cria uma automação clássica (gatilho+ação) -- bloqueia ai_qualify_lead habilitado no plano Básico",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome da automação (até 200 caracteres), só para sua própria organização -- a UI mostra para o usuário, a entrega não depende dele."
        },
        "event_type": {
          "type": "string",
          "description": "Evento que dispara a automação: `lead_created`, `lead_status_changed`, `scheduled`, `form_submitted`, `tag_added` ou `message_received`."
        },
        "conditions": {
          "type": "object",
          "description": "Filtro aplicado ao evento antes de rodar as ações. Omitido equivale a `{}` (sem filtro, exceto o padrão de `skip_bulk_import` em `lead_created`). A forma de `conditions` depende do `event_type` (todas aceitam o filtro global opcional `tag_contains`, **exceto `tag_added`**):\n\n- **`lead_created`**: `skip_bulk_import` (opcional, string `\"true\"`/`\"false\"` -- nunca um booleano; `\"true\"` ignora leads vindos de importação em massa, é o padrão quando omitido).\n- **`lead_status_changed`**: `from_status` e `to_status` (ambos opcionais, cada um `\"\"` [qualquer] ou um de `novo`, `em_contato`, `qualificado`, `descartado`, `vendido`).\n- **`scheduled`**: `run_at` (obrigatório, data/hora ISO -- aceita tanto `AAAA-MM-DDTHH:mm` quanto um formato com fuso horário); `repeat` (opcional, `once`, `daily` ou `weekly`; omitido equivale a `once`). Depois do 1º disparo, o próprio sistema pode gravar `last_fired` e `scheduled_failed_lead_ids` neste objeto -- a API aceita essas 2 chaves de volta se você as reenviar (por exemplo, ao reler a automação e editar só o nome), mas nunca é preciso defini-las na criação.\n- **`form_submitted`**: `form_id` (opcional, `\"\"`/omitido = qualquer formulário).\n- **`tag_added`**: `tag` (opcional, `\"\"`/omitido = qualquer tag). Este é o único evento que NÃO aceita `tag_contains`.\n- **`message_received`**: não tem campo específico -- só o filtro global `tag_contains`.\n\nQualquer campo fora dessa lista para o `event_type` escolhido é rejeitado com 400."
        },
        "actions": {
          "type": "array",
          "items": {},
          "description": "`actions` é uma lista com 1 a 20 ações, cada uma `{ \"action_type\": ..., \"action_payload\": ... }`. A forma de `action_payload` depende do `action_type`:\n\n- **`send_whatsapp`**: `instance_id` (obrigatório); `message` (obrigatório, a menos que `message_mode` seja `\"template\"`); `message_mode` (opcional, `template`/`free`/`combined`); `whatsapp_template_id` (obrigatório quando `message_mode` é `\"template\"`); `template_bindings` (opcional, só junto de um template); `target` (opcional, `lead` ou `group`); `group_jid` (obrigatório quando `target` é `\"group\"`); `media_url` (opcional, URL http(s) **pública**: quem baixa o arquivo é a Evolution (ou a Meta, nas conexões oficiais), então endereço interno ou reservado e domínio que resolve para eles são recusados com 400, campo `actions[i].action_payload.media_url`; vazio é aceito. Porta diferente de 80 ou 443 e credenciais na URL também são recusadas. A checagem do cadastro depende do DNS: um domínio que ainda não resolve passa. A checagem é refeita a cada envio, e o motor descarta em silêncio a mídia que não passar nela e manda só o texto), `media_type`, `mention_all` (opcional, string `\"true\"`/`\"false\"`).\n- **`send_email`**: `email_config_id`, `subject` e `message` (todos obrigatórios).\n- **`add_tag`** / **`remove_tag`**: `tag` (obrigatório, texto não vazio).\n- **`add_note`**: `note` (obrigatório, texto não vazio).\n- **`send_webhook`**: `url` (obrigatório, http ou https, **destino público**). A ação envia nome, e-mail, telefone, tags e score do lead para essa URL, então, ao criar ou alterar as ações, exige o escopo `leads:read` no token e a permissão de exportar leads do dono. Endereço interno ou reservado (localhost, 10.x, 192.168.x, 169.254.x, nome sem ponto) e domínio que resolve para eles são recusados com 400 (campo `actions[i].action_payload.url`). Domínio ainda sem DNS é aceito; o disparo confere o destino de novo a cada execução. No máximo 10 destinos (hosts) distintos por automação.\n- **`assign_to_group`**: `group_id` (obrigatório).\n- **`update_score`**: `operation` (obrigatório, `set`/`increment`/`decrement`) e `value` (obrigatório, texto representando um inteiro de 0 a 100).\n- **`change_status`**: `status` (obrigatório, um de `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` -- sem valor padrão).\n- **`ai_qualify_lead`**: sem campos (`{}`). Só permitida quando `event_type` é `message_received`; para qualquer outro evento a API rejeita com 400. Exige plano Starter, Pro ou Business para ficar ATIVA (veja abaixo) -- o plano Básico pode salvá-la desativada, mas não ativá-la.\n\nQualquer combinação de `action_type`/`event_type` fora da regra acima, ou um `action_payload` com campo desconhecido/faltando, é rejeitada com 400 -- e derruba a lista INTEIRA (nenhuma ação é salva parcialmente)."
        },
        "enabled": {
          "type": "boolean",
          "description": "Se a automação já nasce ativa. Padrão `true`. Automações com `ai_qualify_lead` em `actions` só podem ficar `enabled: true` nos planos Starter, Pro ou Business -- o plano Básico pode criar/editar a automação, mas só com `enabled: false`. Tentar ativar (ou criar já ativa) uma automação assim no plano Básico devolve 402."
        }
      },
      "required": [
        "name",
        "event_type",
        "actions"
      ]
    },
    "category": "write",
    "scope": "automations:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/automations",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "event_type",
      "conditions",
      "actions",
      "enabled"
    ]
  },
  {
    "name": "dizpara_automations_update",
    "description": "Edita uma automação clássica (nome, condições, ações, event_type ou enabled) -- is_system é somente leitura",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da automação (campo `id` devolvido por `GET /automations`)."
        },
        "name": {
          "type": "string",
          "description": "Novo nome da automação (até 200 caracteres). Omitido = mantém o nome atual."
        },
        "event_type": {
          "type": "string",
          "description": "Evento que dispara a automação: `lead_created`, `lead_status_changed`, `scheduled`, `form_submitted`, `tag_added` ou `message_received`. Se enviado, `conditions` e `actions` também precisam vir na mesma requisição (a API nunca deixa uma automação com evento novo e condição/ação de um evento antigo)."
        },
        "conditions": {
          "type": "object",
          "description": "Novo filtro -- SUBSTITUI o atual por inteiro quando enviado (sem mesclagem); o valor enviado é validado contra o `event_type` ATUAL da automação, ou contra o novo se `event_type` também estiver mudando nesta mesma requisição. Omitido = mantém o filtro atual, sem revalidar. A forma de `conditions` depende do `event_type` (todas aceitam o filtro global opcional `tag_contains`, **exceto `tag_added`**):\n\n- **`lead_created`**: `skip_bulk_import` (opcional, string `\"true\"`/`\"false\"` -- nunca um booleano; `\"true\"` ignora leads vindos de importação em massa, é o padrão quando omitido).\n- **`lead_status_changed`**: `from_status` e `to_status` (ambos opcionais, cada um `\"\"` [qualquer] ou um de `novo`, `em_contato`, `qualificado`, `descartado`, `vendido`).\n- **`scheduled`**: `run_at` (obrigatório, data/hora ISO -- aceita tanto `AAAA-MM-DDTHH:mm` quanto um formato com fuso horário); `repeat` (opcional, `once`, `daily` ou `weekly`; omitido equivale a `once`). Depois do 1º disparo, o próprio sistema pode gravar `last_fired` e `scheduled_failed_lead_ids` neste objeto -- a API aceita essas 2 chaves de volta se você as reenviar (por exemplo, ao reler a automação e editar só o nome), mas nunca é preciso defini-las na criação.\n- **`form_submitted`**: `form_id` (opcional, `\"\"`/omitido = qualquer formulário).\n- **`tag_added`**: `tag` (opcional, `\"\"`/omitido = qualquer tag). Este é o único evento que NÃO aceita `tag_contains`.\n- **`message_received`**: não tem campo específico -- só o filtro global `tag_contains`.\n\nQualquer campo fora dessa lista para o `event_type` escolhido é rejeitado com 400."
        },
        "actions": {
          "type": "array",
          "items": {},
          "description": "Nova lista de ações -- SUBSTITUI a atual por inteiro quando enviada. Omitida = mantém as ações atuais. `actions` é uma lista com 1 a 20 ações, cada uma `{ \"action_type\": ..., \"action_payload\": ... }`. A forma de `action_payload` depende do `action_type`:\n\n- **`send_whatsapp`**: `instance_id` (obrigatório); `message` (obrigatório, a menos que `message_mode` seja `\"template\"`); `message_mode` (opcional, `template`/`free`/`combined`); `whatsapp_template_id` (obrigatório quando `message_mode` é `\"template\"`); `template_bindings` (opcional, só junto de um template); `target` (opcional, `lead` ou `group`); `group_jid` (obrigatório quando `target` é `\"group\"`); `media_url` (opcional, URL http(s) **pública**: quem baixa o arquivo é a Evolution (ou a Meta, nas conexões oficiais), então endereço interno ou reservado e domínio que resolve para eles são recusados com 400, campo `actions[i].action_payload.media_url`; vazio é aceito. Porta diferente de 80 ou 443 e credenciais na URL também são recusadas. A checagem do cadastro depende do DNS: um domínio que ainda não resolve passa. A checagem é refeita a cada envio, e o motor descarta em silêncio a mídia que não passar nela e manda só o texto), `media_type`, `mention_all` (opcional, string `\"true\"`/`\"false\"`).\n- **`send_email`**: `email_config_id`, `subject` e `message` (todos obrigatórios).\n- **`add_tag`** / **`remove_tag`**: `tag` (obrigatório, texto não vazio).\n- **`add_note`**: `note` (obrigatório, texto não vazio).\n- **`send_webhook`**: `url` (obrigatório, http ou https, **destino público**). A ação envia nome, e-mail, telefone, tags e score do lead para essa URL, então, ao criar ou alterar as ações, exige o escopo `leads:read` no token e a permissão de exportar leads do dono. Endereço interno ou reservado (localhost, 10.x, 192.168.x, 169.254.x, nome sem ponto) e domínio que resolve para eles são recusados com 400 (campo `actions[i].action_payload.url`). Domínio ainda sem DNS é aceito; o disparo confere o destino de novo a cada execução. No máximo 10 destinos (hosts) distintos por automação.\n- **`assign_to_group`**: `group_id` (obrigatório).\n- **`update_score`**: `operation` (obrigatório, `set`/`increment`/`decrement`) e `value` (obrigatório, texto representando um inteiro de 0 a 100).\n- **`change_status`**: `status` (obrigatório, um de `novo`, `em_contato`, `qualificado`, `descartado`, `vendido` -- sem valor padrão).\n- **`ai_qualify_lead`**: sem campos (`{}`). Só permitida quando `event_type` é `message_received`; para qualquer outro evento a API rejeita com 400. Exige plano Starter, Pro ou Business para ficar ATIVA (veja abaixo) -- o plano Básico pode salvá-la desativada, mas não ativá-la.\n\nQualquer combinação de `action_type`/`event_type` fora da regra acima, ou um `action_payload` com campo desconhecido/faltando, é rejeitada com 400 -- e derruba a lista INTEIRA (nenhuma ação é salva parcialmente)."
        },
        "enabled": {
          "type": "boolean",
          "description": "Ativa (`true`) ou desativa (`false`) a automação. Omitido = mantém o estado atual. É assim que o botão de pausar/retomar do app funciona. Automações com `ai_qualify_lead` em `actions` só podem ficar `enabled: true` nos planos Starter, Pro ou Business -- o plano Básico pode criar/editar a automação, mas só com `enabled: false`. Tentar ativar (ou criar já ativa) uma automação assim no plano Básico devolve 402."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "automations:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/automations/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "name",
      "event_type",
      "conditions",
      "actions",
      "enabled"
    ]
  },
  {
    "name": "dizpara_automations_delete",
    "description": "Exclui uma automação clássica -- is_system não pode ser excluída pela API",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da automação (campo `id` devolvido por `GET /automations`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "automations:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/automations/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_groups_list",
    "description": "Lista os grupos de leads da organização, com a contagem de membros",
    "inputSchema": {
      "type": "object",
      "properties": {
        "q": {
          "type": "string",
          "description": "Busca por parte do nome, sem diferenciar maiúsculas e minúsculas (de 1 a 100 caracteres)."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "groups:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/groups",
    "pathParams": [],
    "queryParams": [
      "q",
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_groups_get",
    "description": "Detalhe de um grupo de leads (inclui a contagem de membros)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "groups:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/groups/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_groups_create",
    "description": "Cria um grupo de leads (nome único por organização)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome do grupo, de 2 a 50 caracteres."
        },
        "description": {
          "type": [
            "string",
            "null"
          ],
          "description": "Descrição do grupo, até 200 caracteres. Texto vazio ou `null` deixa o grupo sem descrição."
        },
        "color": {
          "type": "string",
          "description": "Cor do grupo no formato `#RRGGBB` (6 dígitos hexadecimais), como `#F59E0B`. Padrão `#09C0E0`."
        },
        "icon": {
          "type": "string",
          "description": "Ícone do grupo: `UsersThree` (padrão), `Star`, `Crown`, `Lightning`, `Heart`, `Tag`, `Briefcase`, `Buildings`, `ShoppingBag`, `Trophy`, `Globe` ou `Rocket`."
        }
      },
      "required": [
        "name"
      ]
    },
    "category": "write",
    "scope": "groups:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/groups",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "description",
      "color",
      "icon"
    ]
  },
  {
    "name": "dizpara_groups_update",
    "description": "Altera nome, descrição, cor ou ícone de um grupo de leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        },
        "name": {
          "type": "string",
          "description": "Novo nome, de 2 a 50 caracteres."
        },
        "description": {
          "type": [
            "string",
            "null"
          ],
          "description": "Descrição do grupo, até 200 caracteres. Texto vazio ou `null` deixa o grupo sem descrição."
        },
        "color": {
          "type": "string",
          "description": "Cor do grupo no formato `#RRGGBB` (6 dígitos hexadecimais), como `#F59E0B`. Padrão `#09C0E0`."
        },
        "icon": {
          "type": "string",
          "description": "Ícone do grupo: `UsersThree` (padrão), `Star`, `Crown`, `Lightning`, `Heart`, `Tag`, `Briefcase`, `Buildings`, `ShoppingBag`, `Trophy`, `Globe` ou `Rocket`."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "groups:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/groups/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "name",
      "description",
      "color",
      "icon"
    ]
  },
  {
    "name": "dizpara_groups_delete",
    "description": "Exclui um grupo de leads (os leads não são apagados, só saem do grupo)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "groups:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/groups/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_groups_members_list",
    "description": "Leads de um grupo (mais recentemente adicionados primeiro), paginado por cursor. Exige que o dono do token possa exportar leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "groups:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/groups/:id/members",
    "pathParams": [
      "id"
    ],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_groups_members_add",
    "description": "Adiciona leads a um grupo (até 200 por chamada; quem já está no grupo é ignorado)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        },
        "lead_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "format": "uuid"
          },
          "description": "IDs dos leads a adicionar, de 1 a 200 por chamada. Todos precisam ser leads da sua organização."
        }
      },
      "required": [
        "id",
        "lead_ids"
      ]
    },
    "category": "write",
    "scope": "groups:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/groups/:id/members",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "lead_ids"
    ]
  },
  {
    "name": "dizpara_groups_members_remove",
    "description": "Remove um lead de um grupo (o lead continua existindo)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do grupo (campo `id` devolvido por `GET /groups`)."
        },
        "lead_id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do lead a remover do grupo."
        }
      },
      "required": [
        "id",
        "lead_id"
      ]
    },
    "category": "write",
    "scope": "groups:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/groups/:id/members/:lead_id",
    "pathParams": [
      "id",
      "lead_id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_smart_lists_list",
    "description": "Lista as smart lists da organização (mais recentes primeiro)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "limit": {
          "type": "integer",
          "description": "Quantidade de itens por página, de 1 a 200. Padrão: 50."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "smartlists:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/smart-lists",
    "pathParams": [],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_smart_lists_get",
    "description": "Detalhe de uma smart list: regras e quantidade de leads que casam hoje",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da lista inteligente (campo `id` de `GET /smart-lists`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "smartlists:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/smart-lists/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_smart_lists_leads_list",
    "description": "Leads que casam com as regras da smart list (mais recentes primeiro, paginado). Exige que o dono do token possa exportar leads",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da lista inteligente (campo `id` de `GET /smart-lists`)."
        },
        "limit": {
          "type": "integer",
          "description": "Quantidade de itens por página, de 1 a 200. Padrão: 50."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "smartlists:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/smart-lists/:id/leads",
    "pathParams": [
      "id"
    ],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_smart_lists_create",
    "description": "Cria uma smart list (bloqueado no plano Básico)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome da lista, de 2 a 50 caracteres."
        },
        "color": {
          "type": "string",
          "description": "Cor da lista no formato `#RRGGBB` (6 dígitos hexadecimais), como `#10B981`. Padrão `#3B82F6`."
        },
        "filters": {
          "type": "object",
          "description": "Regras da lista: `{ \"operator\": \"AND\", \"rules\": [{ \"field\": ..., \"op\": ..., \"value\": ... }] }`. O `operator` só aceita `AND` (ou pode ser omitido). Campos e operadores aceitos são os mesmos de `GET /smart-lists/:id/leads` -- veja a descrição daquela rota. Sem `filters`, a lista nasce sem nenhuma regra (`{ \"operator\": \"AND\", \"rules\": [] }`, `lead_count: 0`). Cada regra aceita no máximo 200 caracteres de valor; até 20 regras por lista."
        }
      },
      "required": [
        "name"
      ]
    },
    "category": "write",
    "scope": "smartlists:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/smart-lists",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "color",
      "filters"
    ]
  },
  {
    "name": "dizpara_smart_lists_update",
    "description": "Altera nome, cor ou filtros de uma smart list (bloqueado no plano Básico)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da lista inteligente (campo `id` de `GET /smart-lists`)."
        },
        "name": {
          "type": "string",
          "description": "Novo nome, de 2 a 50 caracteres."
        },
        "color": {
          "type": "string",
          "description": "Nova cor da lista no formato `#RRGGBB` (6 dígitos hexadecimais), como `#10B981`. Omitido = mantém a cor atual."
        },
        "filters": {
          "type": "object",
          "description": "Novas regras da lista: `{ \"operator\": \"AND\", \"rules\": [{ \"field\": ..., \"op\": ..., \"value\": ... }] }`. O `operator` só aceita `AND` (ou pode ser omitido). Campos e operadores aceitos são os mesmos de `GET /smart-lists/:id/leads` -- veja a descrição daquela rota. Quando enviado, SUBSTITUI todas as regras atuais (não há mesclagem com as regras existentes); omitido = mantém as regras atuais. Cada regra aceita no máximo 200 caracteres de valor; até 20 regras por lista."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "smartlists:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/smart-lists/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "name",
      "color",
      "filters"
    ]
  },
  {
    "name": "dizpara_smart_lists_delete",
    "description": "Exclui uma smart list (apenas proprietários e administradores)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da lista inteligente (campo `id` de `GET /smart-lists`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "smartlists:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/smart-lists/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_tags_list",
    "description": "Lista as tags da organização (registry + tags em uso nos leads) com a contagem de leads",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": "tags:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/tags",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_tags_create",
    "description": "Cadastra uma tag na organização (nome de 1 a 50 caracteres, sem duplicar maiúsculas/minúsculas)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome da tag, de 1 a 50 caracteres."
        }
      },
      "required": [
        "name"
      ]
    },
    "category": "write",
    "scope": "tags:write",
    "rateClass": "write",
    "idempotency": "optional",
    "method": "POST",
    "path": "/tags",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name"
    ]
  },
  {
    "name": "dizpara_tags_delete",
    "description": "Remove a tag da organização inteira (leads, automações e smart lists); aceita o UUID do cadastro ou o nome exato",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "UUID do cadastro da tag ou o nome exato dela (até 200 caracteres, codificado na URL)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "write",
    "scope": "tags:write",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/tags/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_whatsapp_instances_list",
    "description": "Lista as conexões de WhatsApp da organização (filtros: provider, status), sem credenciais",
    "inputSchema": {
      "type": "object",
      "properties": {
        "provider": {
          "type": "string",
          "description": "Filtra pelo tipo de conexão: `evolution` (WhatsApp Web) ou `meta_official` (API Oficial da Meta)."
        },
        "status": {
          "type": "string",
          "description": "Filtra pela situação: `disconnected`, `qr_pending`, `connected` ou `error`."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "whatsapp:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/whatsapp/instances",
    "pathParams": [],
    "queryParams": [
      "provider",
      "status"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_whatsapp_instances_get",
    "description": "Detalhe de uma conexão de WhatsApp (status, qualidade, limites), sem credenciais",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da conexão (o campo `id` devolvido por `GET /whatsapp/instances`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "whatsapp:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/whatsapp/instances/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_email_configs_list",
    "description": "Lista as conexões de e-mail (SMTP) da organização, sem credenciais",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "read",
    "scope": "email:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/email-configs",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_email_configs_get",
    "description": "Detalhe de uma conexão de e-mail (host, porta, remetente), sem credenciais",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da conexão de e-mail (o campo `id` devolvido por `GET /email-configs`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "email:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/email-configs/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_templates_list",
    "description": "Lista os templates de WhatsApp oficial (filtros: status, category, instance_id)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string",
          "description": "Filtra pelo status: `draft` (ainda não enviado à Meta), `pending` (em análise), `approved`, `rejected`, `paused` ou `disabled`."
        },
        "category": {
          "type": "string",
          "description": "Filtra pela categoria: `MARKETING`, `UTILITY` ou `AUTHENTICATION`."
        },
        "instance_id": {
          "type": "string",
          "format": "uuid",
          "description": "Só templates desta conexão (o `id` de `GET /whatsapp/instances`). Uma conexão de outra organização simplesmente não devolve nada."
        },
        "limit": {
          "type": "integer",
          "description": "Itens por página, de 1 a 200 (padrão 50)."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior. Omita na primeira página."
        }
      },
      "required": []
    },
    "category": "read",
    "scope": "templates:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/templates",
    "pathParams": [],
    "queryParams": [
      "status",
      "category",
      "instance_id",
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_templates_get",
    "description": "Detalhe de um template de WhatsApp oficial, com componentes e variáveis",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do template (o campo `id` devolvido por `GET /templates`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "read",
    "scope": "templates:read",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/templates/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_endpoints_list",
    "description": "Lista os endpoints de webhook da organização",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/webhooks/endpoints",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_endpoints_create",
    "description": "Registra um endpoint de webhook (o segredo de assinatura é mostrado UMA vez). Ocupa 1 vaga do limite de endpoints do plano: Básico 1, Starter 3, Pro 10 e Business 25 (o Business sob medida pode ter outro valor). Endpoints pausados e desativados também ocupam vaga até serem excluídos.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Nome para você identificar o endpoint, de 1 a 100 caracteres."
        },
        "url": {
          "type": "string",
          "description": "URL que receberá os eventos. Só `https://`, até 2048 caracteres, sem usuário e senha."
        },
        "events": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Eventos que este endpoint recebe, pelo menos um (repetidos são ignorados). Valores aceitos: `lead.created`, `lead.updated`, `lead.status_changed`, `message.received`, `campaign.completed` e `form.submitted`. Todos, menos `campaign.completed` (só contagens), levam dados de pessoas: assiná-los exige que o token tenha também o escopo `leads:read` (senão 403 `insufficient_scope`)."
        }
      },
      "required": [
        "name",
        "url",
        "events"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "POST",
    "path": "/webhooks/endpoints",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "url",
      "events"
    ]
  },
  {
    "name": "dizpara_webhooks_endpoints_update",
    "description": "Altera nome, URL, eventos ou pausa/reativa um endpoint",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`)."
        },
        "name": {
          "type": "string",
          "description": "Novo nome, de 1 a 100 caracteres."
        },
        "url": {
          "type": "string",
          "description": "Nova URL de destino. Só `https://`, até 2048 caracteres, sem usuário e senha."
        },
        "events": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Nova lista completa de eventos, pelo menos um. Valores aceitos: `lead.created`, `lead.updated`, `lead.status_changed`, `message.received`, `campaign.completed` e `form.submitted`. Todos, menos `campaign.completed` (só contagens), levam dados de pessoas: assiná-los exige que o token tenha também o escopo `leads:read` (senão 403 `insufficient_scope`)."
        },
        "status": {
          "type": "string",
          "description": "`active` para ativar/reativar ou `paused` para pausar."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "PATCH",
    "path": "/webhooks/endpoints/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": [
      "name",
      "url",
      "events",
      "status"
    ]
  },
  {
    "name": "dizpara_webhooks_endpoints_delete",
    "description": "Remove um endpoint (e apaga o segredo e o histórico de entregas)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "DELETE",
    "path": "/webhooks/endpoints/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_endpoints_rotate_secret",
    "description": "Gera um novo segredo de assinatura (o anterior deixa de valer; o novo aparece UMA vez)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "POST",
    "path": "/webhooks/endpoints/:id/rotate-secret",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_endpoints_ping",
    "description": "Envia um evento de teste (webhook.ping) para o endpoint",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "POST",
    "path": "/webhooks/endpoints/:id/ping",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_deliveries_list",
    "description": "Histórico de entregas de um endpoint (mais recentes primeiro)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID do endpoint de webhook (campo `id` de `GET /webhooks/endpoints`)."
        },
        "limit": {
          "type": "integer",
          "description": "Quantidade de entregas por página, de 1 a 200. Padrão: 50."
        },
        "cursor": {
          "type": "string",
          "description": "Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/webhooks/endpoints/:id/deliveries",
    "pathParams": [
      "id"
    ],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_deliveries_get",
    "description": "Detalhe de uma entrega, incluindo o payload enviado",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da entrega (campo `id` de `GET /webhooks/endpoints/:id/deliveries`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "read",
    "idempotency": "none",
    "method": "GET",
    "path": "/webhooks/deliveries/:id",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  },
  {
    "name": "dizpara_webhooks_deliveries_redeliver",
    "description": "Reenvia uma entrega já concluída ou esgotada (mesmo evento, nova tentativa)",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid",
          "description": "ID da entrega (campo `id` de `GET /webhooks/endpoints/:id/deliveries`)."
        }
      },
      "required": [
        "id"
      ]
    },
    "category": "admin",
    "scope": "webhooks:manage",
    "rateClass": "write",
    "idempotency": "none",
    "method": "POST",
    "path": "/webhooks/deliveries/:id/redeliver",
    "pathParams": [
      "id"
    ],
    "queryParams": [],
    "bodyParams": []
  }
]
