import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

// Visibilidade: o que a API pública cria/altera tem que aparecer nas TELAS do sistema.
// Cria coisas pela API (token de teste em API_E2E_TOKEN, minted fora do teste) e confere
// cada uma na tela correspondente. Roda contra produção real (projeto "prod") e apaga tudo
// no final. Sem API_E2E_TOKEN o teste é pulado.
//
//   API_E2E_TOKEN=dzp_live_... pnpm exec playwright test e2e/prod/api-visibility.spec.ts --project=prod

const API = 'https://api.dizpara.com/v1'
const TOKEN = process.env.API_E2E_TOKEN ?? ''
const RUN = String(Date.now())
const LEAD_NAME = `E2E Visibilidade ${RUN}`
const GROUP_NAME = `E2E Grupo ${RUN}`
const FORM_TITLE = `E2E Formulario ${RUN}`
const TAG = `e2e-vis-${RUN.slice(-6)}`
const NOTE = `Nota criada pela API ${RUN}`

test.skip(!TOKEN, 'defina API_E2E_TOKEN (token de teste da API pública)')

interface Created {
  leadId?: string
  groupId?: string
  formId?: string
}

// Cada rota devolve um corpo diferente; este spec só lê o `id` das criações.
interface ApiData {
  id: string
}

interface ApiResult {
  status: number
  data: ApiData
  error?: { code: string; message: string }
}

async function call(request: APIRequestContext, method: 'POST' | 'PUT' | 'GET' | 'DELETE', path: string, data?: unknown): Promise<ApiResult> {
  const res = await request.fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    data: data === undefined ? undefined : JSON.stringify(data),
  })
  const text = await res.text()
  const body = text ? (JSON.parse(text) as { data?: ApiData; error?: { code: string; message: string } }) : {}
  return { status: res.status(), data: body.data as ApiData, error: body.error }
}

async function seeText(page: Page, text: string): Promise<void> {
  // Só elementos VISÍVEIS: várias telas renderizam duas cópias (tabela desktop + cartão mobile).
  await expect(
    page.getByText(text).filter({ visible: true }).first(),
    `"${text}" deveria aparecer na tela`,
  ).toBeVisible({ timeout: 20_000 })
}

test.describe('Itens criados pela API aparecem nas telas (produção)', () => {
  test.describe.configure({ mode: 'serial' })
  const created: Created = {}

  test.afterAll(async ({ playwright }) => {
    const request = await playwright.request.newContext()
    for (const [path, id] of [
      ['leads', created.leadId],
      ['groups', created.groupId],
      ['forms', created.formId],
    ] as const) {
      if (id) await call(request, 'DELETE', `/${path}/${id}`)
    }
    await request.dispose()
  })

  test('cria lead, grupo e formulário pela API', async ({ request }) => {
    const phone = `5581${String(Date.now()).slice(-9)}`
    const lead = await call(request, 'POST', '/leads', {
      name: LEAD_NAME, email: `vis${RUN.slice(-6)}@example.com`, phone, category: 'Teste E2E', city: 'Recife', state: 'PE',
      tags: [TAG], notes: NOTE,
    })
    expect(lead.status, JSON.stringify(lead.error)).toBe(201)
    created.leadId = lead.data.id

    const stage = await call(request, 'PUT', `/leads/${created.leadId}/stage`, { status: 'em_contato' })
    expect(stage.status, JSON.stringify(stage.error)).toBe(200)

    const group = await call(request, 'POST', '/groups', { name: GROUP_NAME, color: '#F59E0B', icon: 'Crown' })
    expect(group.status, JSON.stringify(group.error)).toBe(201)
    created.groupId = group.data.id
    const member = await call(request, 'POST', `/groups/${created.groupId}/members`, { lead_ids: [created.leadId] })
    expect(member.status, JSON.stringify(member.error)).toBeLessThan(300)

    const form = await call(request, 'POST', '/forms', {
      title: FORM_TITLE, slug: `e2e-vis-${RUN}`, button_text: 'Enviar',
      fields: [
        { key: 'name', type: 'text', label: 'Nome', required: true },
        { key: 'email', type: 'email', label: 'E-mail', required: true },
      ],
    })
    expect(form.status, JSON.stringify(form.error)).toBe(201)
    created.formId = form.data.id
  })

  test('Leads: o lead aparece na lista, com tag e nota no painel', async ({ page }) => {
    await page.goto('/leads')
    await page.getByPlaceholder('Buscar por nome...').fill(LEAD_NAME)
    await seeText(page, LEAD_NAME)
    await page.getByText(LEAD_NAME).filter({ visible: true }).first().click()
    await seeText(page, TAG)
    await seeText(page, NOTE)
  })

  test('Pipeline: o lead aparece na etapa para a qual foi movido pela API', async ({ page }) => {
    await page.goto('/pipeline')
    await seeText(page, LEAD_NAME)
  })

  test('Grupos: o grupo aparece na lista e mostra o lead como membro', async ({ page }) => {
    await page.goto('/groups')
    await seeText(page, GROUP_NAME)
    await page.goto(`/groups/${created.groupId}`)
    await seeText(page, LEAD_NAME)
  })

  test('Formulários: o formulário aparece na lista', async ({ page }) => {
    await page.goto('/forms')
    await seeText(page, FORM_TITLE)
  })

  // O inverso: item APAGADO pela API some da tela já aberta (DELETE do Realtime não aceita filtro).
  for (const screen of [
    { name: 'Leads', path: '/leads', search: 'Buscar por nome...', route: 'leads' },
    { name: 'Grupos', path: '/groups', route: 'groups' },
    { name: 'Formulários', path: '/forms', route: 'forms' },
  ]) {
    test(`Tela aberta (${screen.name}): item apagado pela API some sem recarregar`, async ({ page, request }) => {
      const stamp = `${Date.now()}`
      const name = `E2E Apagar ${screen.name} ${stamp}`
      const payload =
        screen.route === 'leads' ? { name, phone: `5581${stamp.slice(-9)}`, category: 'E2E' }
          : screen.route === 'groups' ? { name }
            : { title: name, slug: `e2e-apagar-${stamp}`, button_text: 'Enviar', fields: [{ key: 'name', type: 'text', label: 'Nome', required: true }, { key: 'email', type: 'email', label: 'E-mail', required: true }] }
      const made = await call(request, 'POST', `/${screen.route}`, payload)
      expect(made.status, JSON.stringify(made.error)).toBe(201)
      try {
        await page.goto(screen.path)
        if (screen.search) await page.getByPlaceholder(screen.search).fill(name)
        await seeText(page, name)
        const started = Date.now()
        await call(request, 'DELETE', `/${screen.route}/${made.data.id}`)
        await expect(page.getByText(name).filter({ visible: true }), `"${name}" deveria sumir SEM recarregar a tela`).toHaveCount(0, { timeout: 45_000 })
        console.log(`[tempo] ${screen.name}: sumiu sozinho em ${Date.now() - started} ms`)
      } finally {
        await call(request, 'DELETE', `/${screen.route}/${made.data.id}`)
      }
    })
  }

  // Quem usa o N8N costuma deixar a tela JÁ ABERTA: o que a API cria precisa aparecer sozinho
  // (Realtime/polling), sem F5. Cada tela é medida e o tempo é registrado.
  for (const screen of [
    { name: 'Leads', path: '/leads', search: 'Buscar por nome...' },
    { name: 'Grupos', path: '/groups' },
    { name: 'Formulários', path: '/forms' },
  ]) {
    test(`Tela aberta (${screen.name}): item criado pela API aparece sem recarregar`, async ({ page, request }) => {
      const stamp = `${Date.now()}`
      const name = `E2E Vivo ${screen.name} ${stamp}`
      await page.goto(screen.path)
      if (screen.search) await page.getByPlaceholder(screen.search).fill(name)
      await page.waitForTimeout(1500)

      let id: string | undefined
      let route = ''
      if (screen.name === 'Leads') {
        const r = await call(request, 'POST', '/leads', { name, phone: `5581${stamp.slice(-9)}`, category: 'E2E' })
        expect(r.status, JSON.stringify(r.error)).toBe(201)
        id = r.data.id; route = 'leads'
      } else if (screen.name === 'Grupos') {
        const r = await call(request, 'POST', '/groups', { name })
        expect(r.status, JSON.stringify(r.error)).toBe(201)
        id = r.data.id; route = 'groups'
      } else {
        const r = await call(request, 'POST', '/forms', {
          title: name, slug: `e2e-vivo-${stamp}`, button_text: 'Enviar',
          fields: [{ key: 'name', type: 'text', label: 'Nome', required: true }, { key: 'email', type: 'email', label: 'E-mail', required: true }],
        })
        expect(r.status, JSON.stringify(r.error)).toBe(201)
        id = r.data.id; route = 'forms'
      }
      const started = Date.now()
      try {
        await expect(page.getByText(name).filter({ visible: true }).first(), `"${name}" deveria aparecer SEM recarregar a tela`).toBeVisible({ timeout: 45_000 })
        console.log(`[tempo] ${screen.name}: apareceu sozinho em ${Date.now() - started} ms`)
      } finally {
        if (id) await call(request, 'DELETE', `/${route}/${id}`)
      }
    })
  }
})
