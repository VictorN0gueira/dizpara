# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/). Este arquivo começa a ser mantido agora — **não é uma reconstrução retroativa** dos 1494+ commits anteriores. Pra histórico completo, `git log` é a fonte de verdade; commits seguem [Conventional Commits](https://www.conventionalcommits.org/) desde o início do projeto, então `git log --oneline` já é praticamente um changelog navegável.

## [Não lançado]

### Adicionado
- Campanhas recorrentes (diária/semanal/mensal), com motor de materialização de ocorrências, estatísticas e disparo manual
- Editor de fluxos visuais (Fluxos PLUS) com nós de IA, HTTP, MCP e base de conhecimento
- Qualidade técnica do repositório: templates de PR/issue, CI de segurança (gitleaks, `pnpm audit`), documentação completa (arquitetura, instalação, variáveis de ambiente)

### Alterado
- Estrutura do repositório: o frontend (código, configs, `Dockerfile` e `nginx.conf`) passou a viver em `frontend/`. No Easypanel o serviço precisa de Caminho de Build `/frontend`, e os comandos `pnpm` rodam dentro de `frontend/`

### Corrigido
- Apagão de cadastro (público e superadmin) causado por limite de plano mal contando gatilhos de onboarding
- Redirecionamento inseguro (`http://`) e sinalização confusa pro Google em posts de blog inexistentes/removidos
- Rótulo de plano inconsistente entre painel admin ("Inicial") e tela de faturamento ("Starter")
- Diálogo de confirmação escondido atrás de modal aberto (bug de z-index)

## Convenção daqui pra frente

Ao abrir um PR com mudança visível pro usuário ou pra quem opera o sistema, adicione uma linha em `[Não lançado]` na categoria certa (`Adicionado`/`Corrigido`/`Alterado`/`Removido`/`Segurança`). Não é necessário pra `chore`/`docs`/`test` que não mudam comportamento.
