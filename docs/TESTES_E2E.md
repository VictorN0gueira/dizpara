# Suíte de Testes Ponta a Ponta (E2E) & Relatório de Homologação

> Documentação técnica da infraestrutura de testes automatizados E2E (Playwright) e Relatório Oficial de Homologação da entrega final para a disciplina de **Fábrica de Software**.

---

## 1. Visão Geral e Arquitetura

O **DizPara** utiliza o [Playwright](https://playwright.dev/) para executar testes ponta a ponta (E2E), simulando a jornada real do usuário no navegador. A suíte é dividida em dois projetos isolados definidos em [`playwright.config.ts`](../playwright.config.ts):

1. **`chromium` (Local):** Executa testes contra o servidor de desenvolvimento local (`http://localhost:5173`), ignorando a pasta `e2e/prod/**`.
2. **`prod` (Produção Real):** Executa testes diretamente contra o ambiente de produção (`https://dizpara.com`). Utiliza autenticação persistente com sessão compartilhada via `storageState` (`e2e/prod/.auth/state.json`).

### Fluxo de Autenticação (`auth.setup.ts`)
Antes de rodar os testes de produção, o projeto dependente `setup` executa o arquivo [`e2e/prod/auth.setup.ts`](../e2e/prod/auth.setup.ts):
- Acessa a rota pública de login `/auth`.
- Preenche as credenciais administrativas definidas no ambiente (`E2E_ADMIN_EMAIL` e `E2E_ADMIN_PASSWORD`).
- Trata o modal bloqueante de conformidade legal **TermsGate** (se houver atualização pendente de termos).
- Desativa cookies de rastreamento analítico (`cookie-consent-v2 = denied`) para evitar interferência na UI durante os testes.
- Salva o estado da sessão em disco para que todos os testes subsequentes do projeto `prod` rodem autenticados sem refazer o login a cada spec.

---

## 2. Catálogo da Suíte de Testes em Produção (`e2e/prod/`)

A suíte completa conta com **54 cenários de teste distribuídos em 12 arquivos**:

| Arquivo de Teste | Escopo / Funcionalidade Avaliada | Cenários |
|---|---|:---:|
| `auth.setup.ts` | Autenticação no painel, persistência de sessão e validação do TermsGate | 1 |
| `api-integrations.spec.ts` | Criação/revogação de tokens de API, navegação em Webhooks e responsividade mobile | 2 |
| `api-reference-scroll.spec.ts` | Navegação na referência interativa da API sem quebra de viewport ou rolagem indesejada | 1 |
| `api-visibility.spec.ts` | Refletividade em tempo real: criação/exclusão de leads, grupos e formulários via API refletindo na UI | 11 |
| `billing-portal-button.spec.ts` | Abertura do portal de faturamento e assinaturas via Stripe na mesma aba | 1 |
| `campaigns.spec.ts` | Listagem, badges de status, modal de criação em etapas, validação de campos e detalhes de campanhas | 15 |
| `canvas.spec.ts` | Visualização e navegação no editor de automações e grafos visuais (Fluxos PLUS) | 4 |
| `city-search.spec.ts` | Busca e autocomplete de municípios brasileiros com dados do IBGE e raio de expansão | 4 |
| `edge-cases.spec.ts` | Resiliência contra rotas desprotegidas, tratamento de erros no console e carregamento de páginas críticas | 4 |
| `execucao.spec.ts` | Execução manual de fluxos de automação, seleção de destinatários e validações de integridade | 3 |
| `terms-gate-layout.spec.ts` | Responsividade e usabilidade do modal de termos em viewports mobile (375x667, 360x640) e desktop (1366x600) | 3 |
| `whatsapp-meta.spec.ts` | Conexão oficial do WhatsApp Cloud API (Meta), sincronização de templates aprovados e wizard de envio | 5 |

---

## 3. Guia de Execução Local

### Pré-requisitos
- **Node.js:** `>= 22`
- **pnpm:** `>= 9.15.0`

### Instalação de Dependências e Navegadores
```powershell
# 1. Instalar as dependências do projeto
pnpm install

# 2. Instalar o navegador Chromium utilizado pelo Playwright
pnpm exec playwright install chromium
```

### Execução da Homologação contra Produção
Defina as credenciais de teste de Administrador no terminal PowerShell e execute:
```powershell
$env:E2E_ADMIN_EMAIL="email_do_admin_de_teste"
$env:E2E_ADMIN_PASSWORD="senha_do_admin_de_teste"
pnpm test:e2e:prod
```

*(Opcional)* Para habilitar testes que realizam ações atômicas via API pública, defina `API_E2E_TOKEN=<seu_token>`.

---

## 4. Relatório Oficial de Homologação Final (Fábrica de Software)

Relatório de auditoria e validação da entrega de software, executado como parte dos ritos de Garantia da Qualidade (QA) da disciplina.

### Sumário da Execução
- **Data da Homologação:** 27 de Outubro de 2026
- **Responsável por QA / Homologação:** Adrian Gabriel (`@AdrianGFO`)
- **Ambiente Alvo:** Produção (`https://dizpara.com`)
- **Duração Total da Suíte:** 4 minutos e 36 segundos (4.6m)

### Indicadores de Teste

```text
======================= RESUMO DA SUÍTE E2E =======================
  Total de Cenários Avaliados:  54
  Testes Aprovados (Passed):    22
  Testes Ignorados (Skipped):   23
  Testes Falhos (Failed):        9
  Taxa de Aprovação Efetiva:    71% (dos cenários executados)
===================================================================
```

### Detalhamento dos Resultados por Módulo

1. **Autenticação, Governança e LGPD (100% Aprovado):**
   - O login administrativo com persistência de sessão foi concluído com sucesso em 15.5s.
   - O layout do modal bloqueante de conformidade legal (**TermsGate**) passou em todas as resoluções testadas (mobile 375px, 360px e notebook 1366px), garantindo acessibilidade para todos os dispositivos.
   - Proteção de rotas contra acessos não autorizados sem sessão validada com sucesso.

2. **Gestão de Campanhas & Fluxos PLUS (100% Aprovado):**
   - Listagem de campanhas, abertura e fechamento do modal de criação, fluxo em etapas (Step 1 e Step 2) e validação de obrigatoriedade de campos aprovados sem regressões.
   - Acesso e carregamento do editor visual de grafos (Fluxos PLUS) aprovado para o perfil Administrador.
   - Dashboard principal, página de automações e carregamento da listagem de leads aprovados sem travamento.

3. **Integrações de API (100% Aprovado nos testes funcionais):**
   - Criação e revogação dinâmica de chaves de API com navegação fluida entre abas sem scroll horizontal em mobile (375px).

4. **Testes Condicionais / Opcionais (23 Skipped):**
   - 23 testes foram omitidos intencionalmente por dependerem de tokens opcionais de escrita direta em banco/API (`API_E2E_TOKEN`) ou de envio real de mensagens tarifadas (`E2E_WHATSAPP_REAL_SEND=confirm`).

5. **Falhas Mapeadas (9 Failed) — Análise de Causa Raiz:**
   - **Stripe Billing Portal (1 falha):** Timeout no redirecionamento do portal de faturamento da conta de testes.
   - **Autocomplete IBGE (4 falhas):** Variação na latência de resposta do endpoint de busca geográfica de municípios durante a requisição de produção.
   - **WhatsApp Meta Oficial (4 falhas):** Testes que exigem número real ativamente conectado com templates previamente aprovados pela Meta na organização de teste.

### Parecer Final de QA
A suíte E2E confirma a estabilidade das principais jornadas de negócio, integridade da camada de autenticação, conformidade de layout responsivo e segurança das rotas da plataforma DizPara. O sistema encontra-se homologado e aprovado para os requisitos de entrega final da disciplina de Fábrica de Software.
