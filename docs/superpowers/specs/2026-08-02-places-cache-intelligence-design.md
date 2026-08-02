# Cache Inteligente Cross-Org da Places API + Estatísticas de Uso — Design

## Contexto e motivação

O usuário está com medo real do custo da Google Places API (New) — a conta está em trial gratuito do Google Cloud com um número limitado de dias restantes, e não existe hoje nenhuma forma de ver, dentro do próprio DizPara, quantas chamadas pagas estão sendo feitas.

Investigação de código confirmou que **parte da mitigação de custo já existe em produção**: `lead_search_cache` (migration 398) já é uma tabela **global entre organizações** — duas orgs que buscam o mesmo nicho+cidade (texto idêntico após lowercase+trim) compartilham o resultado da Text Search sem uma pagar a chamada da outra, e sem que nenhuma das duas saiba disso. O gap real é que esse match é só por **texto exato**: "academia" e "academias", ou "Recife" e "Recife, PE", geram hashes diferentes e não se beneficiam do cache.

Este design cobre duas coisas:
1. **Ampliar o match do cache** pra reconhecer buscas equivalentes mesmo com grafia diferente ou nicho sinônimo, reduzindo ainda mais as chamadas pagas.
2. **Dar visibilidade real** (não existe hoje) de quantas chamadas reais foram feitas vs. economizadas, no painel `/admin/sistema` já existente.

## Escopo

### Dentro do escopo
- Pipeline de match em cascata (exato → trigram → semântico) na função `getPlacesWithCache()` de `collect-leads/index.ts`.
- Tabela de log de uso da Places API (1 linha por busca, hit ou miss).
- Nova seção "Uso da Places API" em `/admin/sistema`, ao vivo (Realtime), com total de chamadas reais vs. economizadas, quebra por organização, e tendência diária.
- Bateria de testes cobrindo especificamente a correção do match fuzzy (positivos e negativos) e o comportamento à prova de falhas.

### Fora do escopo
- Qualquer teto/bloqueio de gasto (o usuário rejeitou explicitamente — "acabaria com a proposta do sistema").
- Alterar o cache de fotos (`resolvePhotoUrl`) ou a Geocoding API — este design cobre só a Text Search (o maior custo).
- Sinônimos "curados à mão" (lista manual) — foi descartado em favor do embedding semântico.
- Alertas automáticos de orçamento (fica pro usuário configurar direto no Google Cloud, se quiser).

## Arquitetura: pipeline de match em cascata

Cada busca (1 nicho + 1 cidade) passa por até 3 tentativas de cache antes de qualquer chamada real ao Google, na ordem do mais barato/rápido pro mais caro:

1. **Match exato** (já existe, inalterado) — hash SHA-256 de `nicho|cidade` normalizados. Custo zero, resposta instantânea.
2. **Match por trigram** (novo) — usa a extensão `pg_trgm` do Postgres pra achar entradas cujo texto é *suficientemente parecido* (erro de digitação, singular/plural, variações de formatação de cidade como "Recife, PE" vs "Recife"). Roda inteiramente dentro do banco via uma função SQL nova; custo zero, resposta instantânea. Exige similaridade mínima tanto no nicho quanto na localização — as duas dimensões precisam bater, não só uma.
3. **Match semântico** (novo) — só roda se os dois passos acima não acharem nada. O texto do nicho é transformado em um vetor de embedding (reaproveitando o helper `_shared/embeddings.ts` já usado pela Base de Conhecimento, provider OpenAI `text-embedding-3-small`, mesma dimensão 1536 já usada pela extensão `pgvector` já habilitada no banco) e comparado por similaridade de cosseno contra os nichos já cacheados **na mesma cidade** (localização ainda filtrada por trigram/exato — só o nicho precisa de semântica). Só aceita o resultado se a similaridade for **alta** (limiar configurável, definido inicialmente em 0.90) — abaixo disso, o match é descartado e o pipeline segue como se fosse um miss.
4. Se as 3 tentativas falharem: chamada real à Text Search API (comportamento atual, inalterado). O resultado é salvo no cache (como hoje) **e também** tem seu embedding calculado e armazenado, alimentando matches semânticos futuros — inclusive de outras organizações.

**Por que a ordem importa:** cada camada é estritamente mais cara que a anterior (grátis → grátis → ~400x mais barato que uma chamada Places → chamada Places real). Nunca vale a pena pular uma camada barata pra economia nenhuma.

**Por que o limiar semântico é alto:** o risco real de um match semântico "generoso" é entregar leads de um nicho **diferente e errado** pra uma organização, silenciosamente — ela nunca saberia que o dentista virou cabeleireiro por causa de uma correspondência de baixa confiança. Prefere-se perder uma economia ocasional a arriscar isso.

## Modelo de dados

- `lead_search_cache` ganha uma coluna de embedding (vetor, mesma dimensão da Base de Conhecimento) e índices de trigram no texto do nicho e da localização.
- Nova tabela `places_api_usage_log`: uma linha por busca executada por qualquer organização, registrando o tipo de resultado (exato / trigram / semântico / chamada real), a pontuação de similaridade quando aplicável, e o custo (real ou evitado) daquela busca especificamente. RLS restrita a `platform_admin` pra leitura; só o backend (service role) escreve. Adicionada à publicação Realtime, pro painel atualizar sozinho.
- Nova RPC `SECURITY DEFINER`, restrita a `is_platform_admin()`, agregando essa tabela em: totais (chamadas reais, cache hits por tipo, custo total, economia total), quebra por organização, e série diária — mesmo padrão das RPCs `admin_*` já existentes no painel.

## Painel `/admin/sistema` — nova seção

Uma nova seção "Uso da Places API", seguindo exatamente o padrão visual das seções já existentes (cards isolados, cada um com sua própria query e tratamento de erro independente):
- Cartões de resumo: chamadas reais, chamadas economizadas, custo estimado, economia estimada (em R$).
- Tabela por organização, ordenável.
- Gráfico de tendência diária (chamadas reais vs. cache) — a skill `dataviz` será consultada antes de estilizar, como nas seções anteriores.
- Atualização ao vivo via Realtime (assinatura na tabela de log), sem precisar recarregar a página — mesmo padrão já usado no resto do painel.

## Tratamento de erro (requisito explícito do usuário: à prova de erros)

Esta é a regra mais importante do design: **nenhuma falha nas camadas novas (trigram, embedding, log de estatística) pode impedir uma busca de leads de funcionar.** Se a chamada de embedding falhar (chave ausente, rede, rate limit do provider), ou a função de similaridade der erro no banco, ou a escrita do log de uso falhar — o sistema trata isso exatamente como um cache miss e segue pro próximo passo da cascata (ou pra chamada real, se for o último passo). Nada disso deve lançar uma exceção que quebre a resposta ao usuário. Erros são registrados via `logError()` (helper já existente no painel de observabilidade construído nesta mesma sessão), nunca silenciados sem rastro, mas também nunca bloqueantes.

## Testes

Dado que o usuário pediu explicitamente que a "inteligência da captura" seja testada de ponta a ponta, a bateria de testes cobre:

1. **Regressão do match exato** — confirma que o comportamento atual (hash exato) continua funcionando sem mudança.
2. **Match positivo por trigram** — pares sintéticos conhecidos (ex: "academia"/"academias", "Recife"/"Recife, PE") devem casar.
3. **Match positivo semântico** — um par de sinônimos reais (ex: "dentista"/"clínica odontológica") deve casar via embedding quando trigram falha.
4. **Match negativo (o mais crítico)** — um par de nichos genuinamente diferentes (ex: "restaurante" vs "academia") **não pode** casar em nenhuma camada — teste que existe especificamente pra proteger contra o risco de entregar lead do nicho errado.
5. **Falha simulada do provider de embedding** (chave inválida/rede indisponível) — confirma que o pipeline não quebra e cai para chamada real.
6. **Escrita do log de uso** — confirma que toda busca (hit ou miss, em qualquer camada) gera exatamente uma linha em `places_api_usage_log`, e que uma falha nessa escrita não impede a resposta da busca.
7. **Verificação ao vivo em produção** (mesmo padrão usado nas features anteriores desta sessão): aplicar a migration em dry-run antes do apply real, testar as RPCs novas com um JWT simulado de platform_admin, confirmar visualmente no navegador que o painel atualiza sozinho ao gerar uma busca sintética, e limpar todo dado de teste depois.

## Fora de escopo (decisões explícitas)

- Sem lista de sinônimos mantida manualmente.
- Sem teto de gasto/bloqueio automático.
- Sem alerta de orçamento dentro do DizPara (fica no Google Cloud, se o usuário quiser).
