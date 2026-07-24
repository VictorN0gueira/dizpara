# Regras de Validação do Construtor de Formulários — Design

## Contexto

O usuário criou um formulário de teste no editor (`Forms.tsx` → `FormEditor`, aba "Campos") atribuindo tipos incoerentes com os rótulos/chaves dos campos: um campo com `key: 'name'` recebeu `type: 'rating'` (renderizou como 5 estrelas sob "Nome"), o campo com `key: 'email'` recebeu `type: 'date'` (renderizou como seletor de data sob "E-mail"), e o campo com `key: 'phone'` recebeu `type: 'yes_no'` (renderizou como Sim/Não sob "Telefone"). Ao preencher e enviar, o formulário público (`/f/:slug`) rejeitou o envio com **"E-mail inválido"** — uma mensagem sem sentido para quem só respondeu uma data.

**Causa raiz confirmada** (lida em `supabase/functions/submit-capture-form/index.ts`): o backend valida formato de e-mail com uma checagem **hardcoded pela chave** (`sanitizedFields.email`), completamente **independente do `type`** configurado para aquele campo no editor. O switch de validação por tipo (linhas 167-225 do arquivo) trata `rating`/`multiple_choice`/`yes_no`/`date`, mas **não tem um `case 'email'`** — a checagem de formato de e-mail nunca deveria ter sido "por chave", deveria ter sido "por tipo" desde o início. O editor (`Forms.tsx`), por sua vez, não impede nem avisa sobre esse descompasso tipo↔chave ao configurar o campo.

O construtor de formulários também tem outras lacunas de validação que nunca causaram um bug visível ainda, mas são da mesma natureza (config. permitida pelo editor que quebra o formulário publicado): rótulo vazio, e nenhum limite de campos no editor mesmo o backend rejeitando o envio inteiro acima de 30 campos.

## Decisões já tomadas com o usuário

- **Escopo:** revisão completa das regras do construtor de formulários (não só o bug reportado).
- **Nível de aplicação:** bloquear salvar + auto-corrigir/travar a configuração problemática (não apenas avisar).
- **Formulários já publicados com o descompasso:** **não** serão migrados em massa — corrigem-se naturalmente na próxima vez que o usuário reabrir e salvar esse formulário no editor (ver mecanismo de auto-correção ao carregar, abaixo). O foco do fix imediato é o **backend**, que passa a validar pelo tipo real do campo, protegendo qualquer formulário (antigo ou novo) na hora do envio, independente do editor ter sido usado ou não.

## Catálogo de regras

**Já existentes (mantidas, sem mudança):** opções obrigatórias em `select`/`multiple_choice`; slug único e com charset válido; URL de redirecionamento precisa começar com `http(s)://`; escala de `rating` restrita a 5 ou 10 via UI.

**Novas regras:**

1. **Chave reservada ↔ tipo travado.** Campos com `key` em `{'name', 'email', 'phone'}` têm o seletor "Tipo" travado no único tipo correto para aquela chave (`name`→`text`, `email`→`email`, `phone`→`phone`) — a inconsistência fica **impossível de criar** pela UI, em vez de detectada depois. Ao **carregar** um formulário existente no editor, se um desses campos já estiver com tipo incoerente (caso legado), o estado local do editor já normaliza para o tipo correto antes de exibir — abrir e salvar o formulário já o conserta, sem precisar de um script de migração separado.
2. **Rótulo vazio bloqueado.** `save()` passa a rejeitar (com toast, mesmo padrão da checagem de opções já existente) qualquer campo com `label` vazio ou só espaços.
3. **Aviso ao mudar o tipo de um campo em formulário com envios.** Se o formulário sendo editado já tem `submit_count > 0` e o usuário troca o `type` de um campo que já existia (não um campo novo recém-adicionado), mostrar um aviso não-bloqueante: dados de respostas antigas podem ficar inconsistentes com o novo tipo. Não impede salvar — é informativo.
4. **Limite de 30 campos por formulário, travado no editor (correção de escopo).** O backend (`MAX_FIELDS_COUNT = 30` em `submit-capture-form`) já rejeita a submissão inteira se o formulário tiver mais de 30 campos — mas o editor não impõe esse limite hoje, permitindo criar um formulário com, digamos, 40 campos que fica **inteiramente inutilizável** (toda submissão real falha com "Número de campos excede o limite permitido"). Em vez de um aviso "ao se aproximar" do limite, a regra correta é um **cap rígido**: desabilitar "Adicionar campo" ao atingir 30, com a mesma constante espelhada do backend (documentada com comentário de sincronismo, seguindo o padrão já usado em `FORM_LIMITS`/`WHATSAPP_LIMITS` no projeto).
5. **Backend: validação de e-mail movida de "por chave" para "por tipo".** Em `submit-capture-form/index.ts`: remover a checagem hardcoded de formato de e-mail keyed por `sanitizedFields.email`; adicionar um `case 'email':` ao switch de validação por tipo (o mesmo switch que já trata `rating`/`multiple_choice`/`yes_no`/`date`), aplicando o regex de formato a **qualquer** campo cujo `type` configurado seja `'email'` — seja ele o campo reservado `email` ou um campo customizado extra que o usuário decida criar com esse tipo. Isso fecha a causa raiz para qualquer formulário, publicado por qualquer via (editor atual ou futura).

## Fora de escopo (YAGNI)

- Migração em massa de formulários já publicados com descompasso tipo↔chave (decisão do usuário — corrige-se ao reabrir/salvar).
- Painel educativo documentando as regras para o usuário (documentação pura, sem valor funcional).
- Validação de telefone por tipo no backend (`case 'phone'`) — não há bug reportado nem comportamento quebrado aqui hoje (`normalizePhoneBR` já degrada silenciosamente pra `null` em entrada inválida, comportamento existente e não é o problema em questão); não expandir o escopo do fix do backend além do que a causa raiz exige.
- Regras de lógica condicional entre campos — funcionalidade ainda não construída (prevista para uma fase futura do plano maior de Formulários).

## Arquitetura

- **`src/pages/Forms.tsx` (`FormEditor`):**
  - Novo array `RESERVED_KEY_TYPES: Record<string,CaptureFormField['type']> = { name: 'text', email: 'email', phone: 'phone' }`.
  - Ao inicializar `fields` a partir de `initial?.fields` (linha ~859), mapear cada campo: se `f.key` estiver em `RESERVED_KEY_TYPES` e `f.type` divergir do valor esperado, sobrescrever `f.type` no estado local (auto-correção ao carregar).
  - No render da linha de campo (aba "Campos"), quando `f.key` estiver em `RESERVED_KEY_TYPES`, renderizar o tipo como texto fixo (não o `CustomSelect` editável) com uma nota explicativa curta (ex.: "tipo fixo — campo padrão do lead").
  - `save()`: adicionar a checagem de rótulo vazio (mesmo padrão de toast+return da checagem de opções já existente); adicionar o aviso não-bloqueante de "campo com respostas mudou de tipo" (comparando `fields` atual com `initial?.fields` por `key`, só quando `initial && initial.submit_count > 0`).
  - Nova constante `MAX_FORM_FIELDS = 30` (comentário de sincronismo com `MAX_FIELDS_COUNT` em `submit-capture-form/index.ts`); botão "Adicionar campo" desabilitado quando `fields.length >= MAX_FORM_FIELDS`, com tooltip explicando o motivo.

- **`supabase/functions/submit-capture-form/index.ts`:**
  - Remover o bloco de validação de formato de e-mail keyed por `sanitizedFields.email` (linhas ~106-110 atuais).
  - Adicionar `case 'email':` ao switch existente de validação por `fieldDef.type` (linhas 167-225), aplicando o mesmo regex de formato, retornando o mesmo erro `"${label}: e-mail inválido"` no padrão das demais mensagens desse switch.
  - Nenhuma outra lógica do arquivo muda (dedup, rate-limit, criação de lead, etc. permanecem intactos).

## Testes / verificação

- Reproduzir o bug do print antes do fix (documentar que reproduz); confirmar que some após o fix.
- Criar formulário novo: confirmar que o seletor de tipo para `name`/`email`/`phone` aparece travado (não é possível escolher outro tipo pela UI).
- Editar um formulário legado com o descompasso (recriar o cenário do print via SQL direto na org de teste): abrir no editor, confirmar que o tipo já aparece corrigido antes mesmo de salvar; salvar; confirmar no banco que o `type` persistido está correto.
- Tentar salvar com rótulo vazio: bloqueado com toast.
- Formulário com `submit_count > 0`: trocar o tipo de um campo existente, confirmar o aviso não-bloqueante aparece e o salvamento ainda funciona.
- Formulário com 30 campos: confirmar que "Adicionar campo" fica desabilitado.
- Criar um campo customizado (chave não-reservada) com `type: 'email'`: confirmar que o backend agora valida formato de e-mail nesse campo também (bônus, não regressão).
- Estático: `npx tsc -p tsconfig.app.json --noEmit`, `npm run build`, `deno check --no-lock supabase/functions/submit-capture-form/index.ts` vs. baseline.
