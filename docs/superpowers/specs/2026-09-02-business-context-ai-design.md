# Contexto de Negócio para IA de Qualificação — Design

## Contexto

As 3 Edge Functions de qualificação por IA (`qualify-leads-manual`, `classify-lead-responses`, `trigger-processor` — redesenhadas em [2026-09-02-ai-notes-redesign-design.md](2026-09-02-ai-notes-redesign-design.md)) não sabem em que ramo o cliente do DizPara atua. O prompt é genérico pra qualquer segmento, mesmo quando a análise poderia ser muito mais específica se soubesse, por exemplo, que o cliente é um escritório de advocacia trabalhista.

Hoje existe um seletor "Segmento de atuação" em Configurações (`src/features/settings/Settings.tsx`, array `NICHES`, 12 opções: Contador, Advogado, Dentista, Consultor, Médico/Clínica, Psicólogo, Imobiliária, Agência, Escola/Curso, Nutricionista, Arquiteto, Personal/Academia). Ele grava em `profiles.niche` — por **usuário**, não por organização — e é usado só cosmeticamente (sugestão de templates, exibição no checklist de onboarding). Nunca alimentou nenhum prompt de IA.

**Pedido do usuário** (2 partes):
1. Ampliar o segmento com mais opções e sub-opções, pra IA analisar com base no nicho; se nada estiver marcado, a IA deve continuar genérica. Precisa refletir em tempo real quando o admin atualizar.
2. Um campo de texto livre (limite de caracteres) descrevendo o que o negócio faz/oferece, que a IA também deve usar no diagnóstico — com o mesmo fallback genérico se estiver vazio.

## Modelo de dados

Novos campos em `organizations` (não em `profiles` — ver justificativa abaixo):

```sql
business_segment text              -- chave da taxonomia, ex: 'advogado', ou 'outro'
business_segment_custom text       -- só usado quando business_segment = 'outro'; até 60 caracteres
business_subsegment text           -- chave da sub-opção, ex: 'trabalhista', ou 'outro'; null se nenhuma marcada
business_subsegment_custom text    -- só usado quando business_subsegment = 'outro'; até 60 caracteres
business_description text          -- até 300 caracteres; descrição livre do negócio
```

Constraints:
```sql
ALTER TABLE public.organizations
  ADD CONSTRAINT business_segment_custom_length CHECK (char_length(business_segment_custom) <= 60),
  ADD CONSTRAINT business_subsegment_custom_length CHECK (char_length(business_subsegment_custom) <= 60),
  ADD CONSTRAINT business_description_length CHECK (char_length(business_description) <= 300);
```

**Por que em `organizations` e não em `profiles`**: as 3 Edge Functions já resolvem contexto por `lead.org_id`, e o negócio pertence à conta inteira, não a um usuário específico. Guardar por usuário (como hoje) cria ambiguidade se a propriedade da organização mudar de dono.

**`profiles.niche` é mantido** (decisão do usuário — não remover, para não tocar em `OnboardingChecklist.tsx`/`TeamSection.tsx` agora). Toda edição do segmento na tela nova grava nos dois lugares: `organizations.business_segment` (fonte pra IA) e `profiles.niche` do dono (mantém as duas telas existentes funcionando sem alteração). Sub-segmento e descrição do negócio não têm equivalente em `profiles` — existem só em `organizations`.

### Migração

Nova migration (próximo número livre em `supabase/migrations/`):

1. Adiciona as 5 colunas acima em `organizations`, com as constraints de tamanho.
2. Backfill: `UPDATE organizations o SET business_segment = p.niche FROM profiles p WHERE p.org_id = o.id AND p.role = 'owner' AND p.niche IS NOT NULL` — só preenche `business_segment`; `business_subsegment`/`business_description` ficam `NULL` (não existe dado equivalente pra migrar).

## Taxonomia

Módulo de dados único, espelhado em TypeScript (frontend) e Deno (`supabase/functions/_shared/`) — mesmo padrão de contrato compartilhado já usado para `AiNoteEntry` (ver spec do redesenho de anotações). Sem tabela nova no banco: é uma constante de código, alterável sem migration.

18 segmentos fixos + `outro` (texto livre, até 60 caracteres). Cada segmento fixo tem sub-opções fixas + `outro` (texto livre, até 60 caracteres). Quando o segmento é `outro`, não existe lista de sub-opção.

| Segmento (chave) | Sub-opções |
|---|---|
| `contador` — Contador | Pessoa Física · Pessoa Jurídica · Fiscal/Tributário · Folha/RH · Consultoria Financeira |
| `advogado` — Advogado | Trabalhista · Cível · Tributário · Empresarial · Família · Criminal |
| `dentista` — Dentista/Clínica Odontológica | Ortodontia · Implantodontia · Estética Dental · Odontopediatria · Clínica Geral |
| `consultor` — Consultor de Negócios | Gestão/Estratégia · Marketing · RH · Vendas · Financeiro |
| `medico` — Médico/Clínica | Clínica Geral · Especialidades · Pediatria · Ginecologia · Ortopedia |
| `psicologo` — Psicólogo/Terapeuta | Individual · Casal/Família · Infantil · Coaching · Psiquiatria |
| `imobiliaria` — Imobiliária/Corretor | Residencial · Comercial · Locação · Lançamentos · Terrenos/Rural |
| `agencia` — Agência de Marketing | Tráfego Pago · Redes Sociais · Branding/Design · SEO · Produção de Conteúdo |
| `escola` — Escola/Curso | Idiomas · Reforço Escolar · Técnico/Profissionalizante · Superior/Pós · Infantil |
| `nutricionista` — Nutricionista | Emagrecimento · Esportiva · Clínica · Infantil · Estética |
| `arquiteto` — Arquiteto/Design de Interiores | Residencial · Comercial · Paisagismo · Design de Interiores · Reforma |
| `personal` — Personal/Academia | Musculação · Funcional · Emagrecimento · Reabilitação · Aulas Coletivas |
| `estetica` — Estética/Beleza *(novo)* | Salão de Beleza · Clínica de Estética · Spa/Bem-estar · Barbearia · Nail Design |
| `petshop` — Pet Shop/Veterinária *(novo)* | Clínica Veterinária · Banho e Tosa · Adestramento · Hotel/Creche Pet · Loja de Produtos |
| `construcao` — Construção/Reforma *(novo)* | Construção Civil · Reforma Residencial · Elétrica/Hidráulica · Pintura · Marcenaria |
| `seguros` — Corretora de Seguros *(novo)* | Seguro Auto · Seguro Saúde/Vida · Seguro Empresarial · Seguro Residencial · Consórcio |
| `ecommerce` — Loja/E-commerce *(novo)* | Moda/Vestuário · Eletrônicos · Casa/Decoração · Alimentos · Variedades |
| `eventos` — Buffet/Eventos *(novo)* | Casamentos · Aniversários/Infantil · Corporativo · Formaturas · Decoração |
| `outro` — Outro (texto livre) | — (sem sub-opção) |

Cada sub-opção também tem uma chave estável (ex: `trabalhista`, `civel`) mais `outro` ao final da lista de cada segmento fixo.

```ts
interface BusinessSegmentOption {
  key: string
  label: string
  subOptions: { key: string; label: string }[]  // vazio só para 'outro'
}
```

## Frontend — tela de Configurações

Substitui o `SettingRow` atual de "Segmento de atuação" em `Settings.tsx`:

- **Linha 1** — pills dos 18 segmentos + "Outro" (19 pills, `flex-wrap`).
- **Linha 2** — quando o segmento selecionado é fixo: pills das sub-opções daquele segmento + "Outro" ao final. Quando o segmento é "Outro": linha 2 vira um `<input>` de texto (60 caracteres, contador) para `business_segment_custom`. Quando a sub-opção selecionada é "Outro": um `<input>` de texto (60 caracteres, contador) substitui a linha de pills pra `business_subsegment_custom`.
- **Novo campo — "Sobre o seu negócio"**: `<textarea>` de até 300 caracteres com contador (`123/300`), placeholder orientando o que descrever (o que faz, o que oferece, diferenciais). Mesma regra de permissão de hoje: só o dono da organização edita; não-donos veem "Definido pelo dono da conta".
- Salvar (`saveNiche` renomeada/estendida) grava em `organizations` (todos os 5 campos) e espelha `business_segment` em `profiles.niche` do dono, na mesma chamada.

## Backend — integração com as 3 Edge Functions

Cada função (`qualify-leads-manual`, `classify-lead-responses`, `trigger-processor`) já consulta a organização do lead para outras finalidades (ex.: limites de plano). Essa consulta passa a incluir os 5 campos novos.

Novo helper em `supabase/functions/_shared/business-context.ts`:

```ts
function buildBusinessContext(org: {
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegment: string | null
  business_subsegment_custom: string | null
  business_description: string | null
}): string {
  const segmentLabel = resolveSegmentLabel(org.business_segment, org.business_segment_custom)
  const subsegmentLabel = resolveSubsegmentLabel(org.business_segment, org.business_subsegment, org.business_subsegment_custom)
  const description = org.business_description?.trim() || null

  if (!segmentLabel && !description) return ''

  const lines: string[] = []
  if (segmentLabel) lines.push(`Segmento: ${segmentLabel}${subsegmentLabel ? ` > ${subsegmentLabel}` : ''}`)
  if (description) lines.push(`Descrição: ${description}`)

  return `Contexto do negócio:\n${lines.join('\n')}\n\n`
}
```

`resolveSegmentLabel`/`resolveSubsegmentLabel` usam o mesmo módulo de taxonomia espelhado: se a chave for `'outro'`, retornam o valor `*_custom` diretamente (a IA interpreta texto livre normalmente, sem tratamento especial). Se a chave não for reconhecida ou estiver vazia, retornam `null`.

O resultado de `buildBusinessContext` é injetado no início do prompt de cada função, antes do restante do contexto do lead que já existe hoje.

**Fallback genérico**: quando não há segmento nem descrição preenchidos, `buildBusinessContext` retorna string vazia — nada é injetado no prompt, que fica exatamente como está hoje (comportamento genérico já validado no redesenho de anotações). Não existe um texto de fallback artificial tipo "negócio genérico": a ausência do bloco já produz o comportamento pedido.

**Tempo real**: como as 3 funções já consultam a organização do banco a cada execução (sem cache), qualquer atualização feita pelo admin em Configurações reflete automaticamente na próxima qualificação — não é necessária invalidação de cache.

## Testes

- Testes unitários (Deno) para `buildBusinessContext`: segmento fixo sem sub-opção, segmento fixo com sub-opção, segmento `outro`, sub-opção `outro` com segmento fixo, tudo vazio (retorna `''`), só descrição preenchida (sem segmento).
- Teste de que `resolveSegmentLabel`/`resolveSubsegmentLabel` tratam chave desconhecida (dado legado/corrompido) como `null`, não como erro.
- Verificação manual pós-deploy: preencher segmento + sub-opção + descrição numa conta de teste, rodar "Qualificar por IA" num lead e confirmar que o bloco de contexto aparece nos pontos fortes/atenção/recomendação gerados.

## Fora de escopo

- Não altera o vocabulário de classificação (`promissor|fraco|neutro`, etc.) nem o comportamento de mudança de status do pipeline das 3 funções — só acrescenta contexto de negócio ao prompt.
- Não adiciona UI de administração da taxonomia (é código, não dado) — ajustar segmentos/sub-opções no futuro é uma alteração de código, não uma tela nova.
- Não migra `OnboardingChecklist.tsx`/`TeamSection.tsx` para ler de `organizations` — continuam lendo `profiles.niche`, que passa a ser espelhado a cada edição.
