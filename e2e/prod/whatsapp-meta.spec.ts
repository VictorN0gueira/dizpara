import { test, expect, type Page } from '@playwright/test'

// ────────────────────────────────────────────────────
// WhatsApp API Oficial (Meta) — cobertura E2E
// ────────────────────────────────────────────────────
//
// Até esta tarefa, o fluxo "conectar → criar template → aprovar → enviar"
// da API oficial do WhatsApp (Meta) nunca teve cobertura automatizada —
// toda verificação foi manual, fragmentada entre sessões (ver
// docs/runbooks/whatsapp-oficial-teste-validacao.md).
//
// O que ESTE arquivo cobre (determinístico, rápido, sem depender de
// revisão humana da Meta):
//   1. A conexão de teste já existente aparece saudável em Conexões.
//   2. A tela de Templates lista pelo menos um template aprovado.
//   3. O wizard de campanha permite selecionar esse template aprovado e o
//      preview mostra o conteúdo correto do template.
//
// O que ESTE arquivo DELIBERADAMENTE NÃO cobre:
//   - Conectar uma instância Meta do zero (embedded signup/OAuth real do
//     Facebook — não automatizável de forma estável, precisa de login
//     humano). Reusa a instância de teste já conectada na org
//     "DizPara Admin" (1ebf2337-4e4e-4180-839b-3da2a7218f77):
//     `meta-1303584199506876`, confirmado via SSH/psql em 2026-09-30 como
//     `status='connected'`, `provider='meta_official'` e com 4 templates
//     `status='approved'` (dzp_spike_named, dzp_spike_carrossel,
//     dzp_spike_rico_img, teste_estudio_salvar).
//   - Criar um template novo e esperar a Meta aprovar (revisão HUMANA,
//     pode levar horas/dias — ver o runbook pro checklist manual disso).
//   - Disparar uma campanha de verdade por padrão: ver o describe
//     "Envio real" no fim deste arquivo — fica OFF por padrão porque criar
//     e disparar uma campanha com template é uma transação real (manda
//     mensagem de verdade, e um template MARKETING é cobrado pela Meta —
//     pequeno, ~US$0,06/mensagem, mas não é zero, e consome a cota mensal
//     de campanhas WhatsApp do plano). Rodar isso sem querer em todo
//     `pnpm test:e2e:prod` acumularia campanhas de teste reais e mensagens
//     reais pro lead de teste. Ligar de propósito com
//     E2E_WHATSAPP_REAL_SEND=confirm quando quiser fechar o ciclo de
//     verdade (ver docs/runbooks/verificacao-whatsapp-meta-e2e.md).
//
// Bug real achado (e reportado, não corrigido aqui — fora do escopo desta
// tarefa) ao escrever o teste 1: no viewport 1280×720 (o mesmo que
// `devices['Desktop Chrome']`/playwright.config.ts usa), o texto de
// nome+telefone do card da instância Meta em /connections colapsa pra
// width:0 e fica invisível (badges demais sem quebra de linha espremem o
// bloco `flex-1 min-w-0` a zero). Ver comentário detalhado no teste 1.

// Template simples (BODY com 1 variável nomeada, sem header/carrossel) —
// o melhor candidato pra asserção determinística de preview: menos
// elementos visuais pra divergir entre execuções.
const APPROVED_TEMPLATE_NAME = 'dzp_spike_named'
const APPROVED_TEMPLATE_BODY = 'Ola {{nome}}, este e um teste de parametro nomeado do DizPara.'
// Lead de teste já existente na org, usado deliberadamente em sessões
// anteriores pra validar envios reais de template (telefone é o celular
// pessoal do dono do projeto — nunca usar um lead de cliente real aqui).
const TEST_LEAD_NAME = 'Victor - Teste'

// ────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────

async function goToWhatsAppConnectionsTab(page: Page) {
  await page.goto('/connections')
  await page.waitForLoadState('networkidle')
  const waTab = page.getByRole('button', { name: /^whatsapp$/i }).first()
  await waTab.waitFor({ state: 'visible', timeout: 10_000 })
  await waTab.click()
  await page.waitForTimeout(1_000)
}

async function openNewCampaignWithMetaChannel(page: Page, campaignName: string) {
  await page.goto('/campaigns')
  await page.waitForLoadState('networkidle')
  const newBtn = page.getByRole('button', { name: /nova campanha/i })
    .or(page.locator('[data-testid="new-campaign"]'))
  await newBtn.first().waitFor({ state: 'visible', timeout: 10_000 })
  await newBtn.first().click()

  // Etapa 1/4 (Canal) — o modal deste wizard NÃO usa role="dialog" (achado
  // ao vivo nesta tarefa: campaigns.spec.ts assume role="dialog" pra esse
  // mesmo modal, mas a produção real não expõe essa role — por isso aqui
  // aguardamos por conteúdo visível em vez de um seletor de role).
  const metaCard = page.getByText('WhatsApp API Meta', { exact: true })
  await metaCard.waitFor({ state: 'visible', timeout: 10_000 })
  await metaCard.click()
  await page.getByRole('button', { name: /próximo/i }).click()

  // Etapa 2/4 (Mensagem)
  const nameInput = page.getByPlaceholder(/nome/i)
    .or(page.locator('input[name*="name"]'))
    .first()
  await nameInput.waitFor({ state: 'visible', timeout: 10_000 })
  await nameInput.fill(campaignName)
}

// ────────────────────────────────────────────────────
// 1. Conexão Meta — saúde
// ────────────────────────────────────────────────────

test.describe('WhatsApp API Meta — conexão de teste', () => {
  test('instância Meta aparece conectada e saudável em Conexões', async ({ page }) => {
    await goToWhatsAppConnectionsTab(page)

    // Achado ao vivo nesta tarefa (bug real, reportado — NÃO corrigido
    // aqui, fora do escopo): no viewport 1280×720 usado por padrão por
    // `devices['Desktop Chrome']` (o mesmo que este projeto configura em
    // playwright.config.ts), o bloco de nome/telefone da instância Meta
    // (`<p title={instance_name}>{getWaInstanceDisplayName(inst)}</p>` em
    // Connections.tsx, dentro de `div.flex-1.min-w-0`) colapsa pra
    // width:0 e fica 100% invisível — confirmado via computed style
    // (display:block, width:0px, overflow:hidden). Causa raiz: a linha
    // flex do card (`div.flex.items-center.gap-3.p-3.5`) não quebra linha,
    // e os badges específicos da Meta (qualidade + tier de limite +
    // coexistência + webhook, 5 ao todo) são mais numerosos/longos que os
    // da Evolution (3 badges) — sem espaço sobrando, o bloco `flex-1
    // min-w-0` (nome+telefone) é espremido a zero antes dos badges
    // (que não encolhem). Em 1600×900 ou 1920×1080 o texto aparece
    // normalmente (175px de largura). Por isso os asserts abaixo usam
    // badges (que sobrevivem ao bug) em vez do texto de
    // nome/telefone — testar o texto quebraria este teste por um bug de
    // CSS responsivo, não por uma regressão no fluxo Meta em si.
    await expect(page.getByText('Também no celular')).toBeVisible({ timeout: 10_000 })

    // Qualidade é calculada pela Meta com base em uso real — pode variar
    // entre execuções (GREEN/YELLOW/RED/UNKNOWN), então aceitamos qualquer
    // um dos 4 rótulos conhecidos em vez de travar em "Qualidade alta".
    await expect(
      page.getByText(/qualidade (alta|em atenção|crítica|ainda não avaliada)/i),
    ).toBeVisible()

    await expect(page.getByText(/limite: até \d+ conversas\/dia/i)).toBeVisible()
    await expect(page.getByText('Webhook ativo').first()).toBeVisible()
  })

  test('card da instância Meta tem atalho para gerenciar templates', async ({ page }) => {
    await goToWhatsAppConnectionsTab(page)

    const manageTemplatesLink = page.getByRole('link', { name: /gerenciar templates/i })
    await expect(manageTemplatesLink).toBeVisible({ timeout: 10_000 })
    await expect(manageTemplatesLink).toHaveAttribute('href', '/connections/templates')
  })
})

// ────────────────────────────────────────────────────
// 2. Templates — lista
// ────────────────────────────────────────────────────

test.describe('WhatsApp Templates — Meta oficial', () => {
  test('lista mostra ao menos um template aprovado da instância Meta', async ({ page }) => {
    await page.goto('/connections/templates')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { name: 'Templates de Mensagem' })).toBeVisible()

    // Confirmado via SSH/psql (2026-09-30): a org de teste tem 4 templates
    // approved vinculados a esta instância — usamos o nome de um deles
    // (mais simples, sem mídia) como âncora determinística.
    const approvedRow = page.locator('div.px-5.py-3').filter({ hasText: APPROVED_TEMPLATE_NAME })
    await expect(approvedRow).toBeVisible({ timeout: 10_000 })
    await expect(approvedRow.getByText('Aprovado')).toBeVisible()
    await expect(approvedRow.getByText('Marketing')).toBeVisible()
  })
})

// ────────────────────────────────────────────────────
// 3. Wizard de campanha — seleciona template aprovado (sem concluir)
// ────────────────────────────────────────────────────
//
// Decisão (ver comentário de topo do arquivo): este teste avança o wizard
// até o ponto em que dá pra confirmar que o template aprovado é
// selecionável e o preview mostra o conteúdo certo, e PÁRA aí — nunca
// clica em "Criar campanha". Até esse ponto, avançar passos do wizard é
// só estado local em memória (nenhuma chamada de rede de mutação é feita;
// confirmado ao vivo nesta tarefa: só o clique final em "Criar campanha"
// dispara uma transação real), então repetir este teste não deixa
// nenhum resíduo na organização de teste.

test.describe('Wizard de campanha — template aprovado Meta', () => {
  test('permite selecionar template aprovado e o preview mostra o conteúdo correto', async ({ page }) => {
    await openNewCampaignWithMetaChannel(page, 'E2E probe - selecao de template (nao criar)')

    const templateSelect = page.getByText('Sem template (texto livre)', { exact: true })
    await templateSelect.waitFor({ state: 'visible', timeout: 10_000 })
    await templateSelect.click()

    const templateOption = page.getByText(APPROVED_TEMPLATE_NAME, { exact: true })
    await templateOption.waitFor({ state: 'visible', timeout: 5_000 })
    await templateOption.click()

    // Banner "modo template" — confirma que a UI avisa que o texto livre
    // foi substituído pelo texto do template aprovado.
    await expect(page.getByText(/exatamente o texto do template aprovado/i)).toBeVisible({
      timeout: 8_000,
    })

    // O preview (mock de celular) deve mostrar o corpo real do template —
    // sem interpolação de lead nesta etapa (a Meta só preenche variáveis
    // por destinatário no envio), então o texto aparece com o placeholder
    // literal da variável. `.first()` porque o mesmo texto aparece 2x na
    // tela (editor de binding da variável + mock do celular) — confirmado
    // ao vivo, strict mode do Playwright acusa os 2 matches sem isso.
    await expect(page.getByText(APPROVED_TEMPLATE_BODY).first()).toBeVisible()

    // Fecha sem criar nada.
    await page.getByRole('button', { name: /cancelar/i }).click()
  })
})

// ────────────────────────────────────────────────────
// 4. Envio real — OFF por padrão (ver decisão no topo do arquivo)
// ────────────────────────────────────────────────────
//
// Only roda com E2E_WHATSAPP_REAL_SEND=confirm. Cria e dispara uma
// campanha de verdade usando o template aprovado, pro lead de teste
// "Victor - Teste" (telefone pessoal do dono do projeto, já usado em
// sessões anteriores pra esse exato propósito). Isso GERA CUSTO real
// (template MARKETING) e consome a cota mensal de campanhas WhatsApp do
// plano — nunca rodar em CI/automaticamente.
//
// Aviso de honestidade: a seleção de canal/template/destinatário abaixo
// foi validada ao vivo contra produção nesta tarefa; o trecho que cria a
// campanha e aguarda a confirmação de entrega (dispatchMutation/"Disparar"
// em diante) foi escrito a partir da leitura do código-fonte
// (CampaignDetail.tsx) mas NÃO foi executado nesta sessão — o sandbox
// bloqueou a ação de criar/disparar a campanha como "transação do mundo
// real" (é exatamente por isso que este bloco é opt-in). Rode supervisionado
// na primeira vez antes de confiar nele sem acompanhar.

// Quando a Meta sinaliza restrição na conexão (billing_status 'limited'/'blocked': sem forma de pagamento, número com envio LIMITED etc.) e a
// campanha tem mensagem paga, o produto abre "Restrição detectada na conexão Meta" e só segue com "Continuar mesmo assim". É uma proteção
// correta; este teste opt-in já é de envio real e autorizado, então confirma e deixa a Meta responder. Se ela recusar (ex.: pagamento não
// configurado), o teste falha com o erro real em vez de passar à toa. Primeira execução real: 2026-11-09, o aviso apareceu nas duas etapas.
async function confirmMetaRestrictionIfAsked(page: Page): Promise<void> {
  const aviso = page.getByRole('heading', { name: /restrição detectada na conexão meta/i })
  if (await aviso.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await page.getByRole('button', { name: /continuar mesmo assim/i }).click()
  }
}

test.describe('Envio real com template aprovado — opt-in', () => {
  test('cria, dispara e confirma entrega de uma campanha com template aprovado', async ({ page }) => {
    test.skip(
      process.env.E2E_WHATSAPP_REAL_SEND !== 'confirm',
      'Envio real desligado por padrão (gera custo e mensagem real) — rode com E2E_WHATSAPP_REAL_SEND=confirm',
    )

    const campaignName = `E2E envio real - template aprovado (apagar) ${new Date().toISOString()}`
    await openNewCampaignWithMetaChannel(page, campaignName)

    const templateSelect = page.getByText('Sem template (texto livre)', { exact: true })
    await templateSelect.click()
    await page.getByText(APPROVED_TEMPLATE_NAME, { exact: true }).click()
    await page.getByRole('button', { name: /próximo/i }).click()

    // Etapa 3/4 (Destinatários) — filtra pelo lead de teste dedicado.
    const filterInput = page.getByPlaceholder(/filtrar por nome/i)
    await filterInput.waitFor({ state: 'visible', timeout: 10_000 })
    await filterInput.fill(TEST_LEAD_NAME)
    await page.waitForTimeout(1_000)
    await page.getByText(TEST_LEAD_NAME, { exact: true }).click()
    await page.getByRole('button', { name: /próximo/i }).click()

    // Etapa 4/4 (Agendamento) — "Enviar agora" já vem selecionado por
    // padrão; a campanha nasce como rascunho mesmo em modo imediato
    // (confirmado ao vivo: resumo mostra "Envio: Imediato (como rascunho)").
    await page.getByRole('button', { name: /criar campanha/i }).click()
    await confirmMetaRestrictionIfAsked(page)

    // O app NÃO navega sozinho para o detalhe depois de criar (confirmado ao vivo em 2026-11-09: a URL segue em /campaigns e a campanha
    // aparece na lista como rascunho). Abre o detalhe pelo link da própria linha, como o usuário faria.
    await page.getByRole('link', { name: `Ver detalhes de ${campaignName}` }).click({ timeout: 20_000 })
    await expect(page).toHaveURL(/\/campaigns\/[a-z0-9-]+/, { timeout: 15_000 })

    // Dispara de verdade.
    const dispatchBtn = page.getByRole('button', { name: /^disparar$/i })
    await dispatchBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await dispatchBtn.click()
    await confirmMetaRestrictionIfAsked(page)

    // Confirma entrega ponta a ponta: o contador "Enviados" sai de 0 pra 1,
    // ou a linha do destinatário mostra "Enviado em". Timeout generoso
    // (30s) porque é uma chamada de rede real até a Graph API da Meta,
    // mas não deveria depender de revisão humana (template já aprovado).
    await expect(page.getByText(/enviado em/i)).toBeVisible({ timeout: 30_000 })

    // Nunca deve cair em erro permanente conhecido (template reprovado/
    // pausado, fora da janela, etc.) — se isso falhar, é sinal de bug real
    // no pipeline de template-em-campanha, não deste teste.
    await expect(page.getByText(/template.*indispon[íi]vel|template_unavailable/i)).not.toBeVisible()

    // Nota: esta campanha de teste fica na lista marcada "(apagar)" --
    // segue o mesmo padrão já usado por outras campanhas de teste da
    // mesma org (ver lista em /campaigns). Limpeza é manual, de propósito
    // (apagar uma campanha que já enviou mexe em destinatários/histórico
    // real — não é uma operação pra automatizar aqui).
  })
})
