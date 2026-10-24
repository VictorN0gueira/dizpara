// Registro único das rotas da API pública. `api-v1/index.ts` compila esta lista
// no boot (compileRoutes lança se houver rota duplicada ou path malformado --
// o boot-health-check do deploy pega, nunca vira erro em request).
//
// Cada módulo exporta um `RouteDef[]`. Ao criar um módulo novo, registre aqui E
// atualize a referência (src/features/api/lib/reference/) -- o teste de
// paridade da documentação falha se uma rota existir só de um lado.
//
// `leadRoutes` já inclui as rotas de ação por lead (`leadActionRoutes`: notas,
// score, tags, etapa); não registre as duas.

import type { RouteDef } from '../types.ts'
import { analyticsRoutes } from './analytics.ts'
import { automationRoutes } from './automations.ts'
import { campaignRoutes } from './campaigns.ts'
import { emailConfigRoutes } from './email-configs.ts'
import { formRoutes } from './forms.ts'
import { groupRoutes } from './groups.ts'
import { leadCaptureRoutes } from './lead-capture.ts'
import { leadRoutes } from './leads.ts'
import { meRoutes } from './me.ts'
import { pipelineRoutes } from './pipeline.ts'
import { smartListRoutes } from './smart-lists.ts'
import { tagRoutes } from './tags.ts'
import { webhookRoutes } from './webhooks.ts'
import { whatsappRoutes } from './whatsapp.ts'

export const allRoutes: RouteDef[] = [
  ...meRoutes,
  ...analyticsRoutes,
  ...leadRoutes,
  ...leadCaptureRoutes,
  ...campaignRoutes,
  ...formRoutes,
  ...pipelineRoutes,
  ...automationRoutes,
  ...groupRoutes,
  ...smartListRoutes,
  ...tagRoutes,
  ...whatsappRoutes,
  ...emailConfigRoutes,
  ...webhookRoutes,
]
