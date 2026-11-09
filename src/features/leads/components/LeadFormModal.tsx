import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import {
  X,
  User,
  EnvelopeSimple,
  Phone,
  MapPin,
  Globe,
  Star,
  Buildings,
  CircleNotch,
  Check,
  Gear,
  Sliders,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { TagPicker } from '@/shared/ui/tag-picker'
import { CustomSelect } from '@/shared/ui/custom-select'
import { fetchAllOrgTags } from '@/shared/lib/tags'
import { normalizeWebsiteInput } from '@/shared/lib/safeUrl'
import type { DbLead, DbLeadCustomFieldDefinition } from '@/shared/types/database'
import { usePipelineStages } from '@/features/pipeline/hooks/usePipelineStages'
import { DEFAULT_PIPELINE_STAGES } from '@/features/pipeline/components/pipelineDefaults'

const schema = z.object({
  name: z.string().trim().min(1, 'Nome obrigatório'),
  email: z.string().email('Email inválido').optional().or(z.literal('')),
  phone: z.string().optional(),
  category: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().max(2, 'Use a sigla (ex: SP)').optional(),
  // Aceita `www.loja.com.br` (vira https://) e recusa `javascript:`/`data:` etc.: só http(s) chega ao banco (CHECK da migration 633).
  website: z.string().refine((v) => !v.trim() || normalizeWebsiteInput(v) !== null, 'URL inválida').optional(),
  cnpj: z.string().optional().nullable(),
  rating: z.coerce.number().min(0).max(5).optional().or(z.literal('')),
  // Pipeline dinâmico (migration 546/547): status deixou de ser um enum
  // fechado de 4 valores -- pode ser um estágio customizado da org.
  status: z.string().min(1, 'Selecione um status'),
  tags: z.string().optional(),
})

type FormData = z.infer<typeof schema>

interface Props {
  lead?: DbLead
  defaultStatus?: string
  onClose: () => void
  onSuccess: () => void
}

export function LeadFormModal({ lead, defaultStatus, onClose, onSuccess }: Props) {
  const { org } = useOrg()
  const isEditing = !!lead

  // Achado HIGH dos reviews (2026-10-01): statusOptions era fixo nos 4
  // estágios de sistema -- editar um lead em 'vendido' ou em estágio
  // customizado mostrava o <CustomSelect> vazio (sem item correspondendo ao
  // value salvo), e salvar sem perceber rebaixava o lead silenciosamente pra
  // uma das 4 opções visíveis. Agora populado a partir de pipeline_stages,
  // sempre incluindo o status atual do lead mesmo que ele não esteja na
  // lista (ex.: estágio soft-deletado entre a abertura do form e o save).
  const { data: pipelineStages } = usePipelineStages(org?.id)
  const statusOptions = useMemo(() => {
    const base = (pipelineStages ?? DEFAULT_PIPELINE_STAGES).map(s => ({ value: s.status, label: s.label }))
    if (lead?.status && !base.some(o => o.value === lead.status)) {
      return [...base, { value: lead.status, label: lead.status }]
    }
    return base
  }, [pipelineStages, lead?.status])
  const [step, setStep] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [customFieldDefs, setCustomFieldDefs] = useState<DbLeadCustomFieldDefinition[]>([])
  const [customValues, setCustomValues] = useState<Record<string, string>>({})

  const STEPS = [
    { title: 'Identidade', subtitle: 'Nome e contatos', icon: User },
    { title: 'Detalhes', subtitle: 'Local e informações', icon: Gear },
    ...(customFieldDefs.length > 0 ? [{ title: 'Extras', subtitle: 'Campos personalizados', icon: Sliders }] : []),
  ]

  useEffect(() => {
    supabase.from('lead_custom_field_definitions').select('*').order('sort_order').then(({ data, error }) => {
      if (error) {
        return
      }
      setCustomFieldDefs((data ?? []) as DbLeadCustomFieldDefinition[])
    }, () => {
      // silently ignore unexpected fetch errors
    })
  }, [])

  // Fecha no Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  // Pre-fill custom fields when editing
  useEffect(() => {
    if (lead?.custom_fields) {
      const cf = lead.custom_fields as Record<string, unknown>
      setCustomValues(Object.fromEntries(Object.entries(cf).map(([k, v]) => [k, String(v ?? '')])))
    }
  }, [lead])

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    trigger,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: '', email: '', phone: '', category: '',
      address: '', city: '', state: '', website: '', cnpj: '',
      rating: '', status: defaultStatus ?? 'novo', tags: '',
    },
  })

  useEffect(() => {
    if (lead) {
      reset({
        name: lead.name,
        email: lead.email ?? '',
        phone: lead.phone ?? '',
        category: lead.category ?? '',
        address: lead.address ?? '',
        city: lead.city ?? '',
        state: lead.state ?? '',
        website: lead.website ?? '',
        cnpj: lead.cnpj ?? '',
        rating: lead.rating ?? '',
        status: lead.status,
        tags: lead.tags?.join(', ') ?? '',
      })
    }
  }, [lead, reset])

  const nameValue = watch('name')
  const emailValue = watch('email')
  const tagsValue = watch('tags') ?? ''
  const tagsArray = tagsValue ? tagsValue.split(',').map(t => t.trim()).filter(Boolean) : []
  const StepIcon = STEPS[step].icon

  // Sugestões = união de tags em leads + registry (Settings > Tags)
  const { data: tagSuggestions = [] } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: fetchAllOrgTags,
    enabled: !!org?.id,
  })

  function getInitials(name: string) {
    return name.trim().split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join('')
  }

  async function goNext() {
    setError(null)
    if (step === 0) {
      const ok = await trigger(['name', 'email', 'phone', 'website'])
      if (!ok) return
      setStep(1)
    } else if (step === 1 && customFieldDefs.length > 0) {
      setStep(2)
    } else {
      handleSubmit(onSubmit)()
    }
  }

  async function onSubmit(data: FormData) {
    setError(null)
    const payload = {
      name: data.name,
      email: data.email || null,
      phone: data.phone || null,
      category: data.category || null,
      address: data.address || null,
      city: data.city || null,
      state: data.state ? data.state.toUpperCase() : null,
      website: normalizeWebsiteInput(data.website),
      cnpj: data.cnpj || null,
      rating: data.rating !== '' && data.rating !== undefined ? Number(data.rating) : null,
      status: data.status,
      tags: data.tags ? data.tags.split(',').map(t => t.trim()).filter(Boolean) : [],
    }
    // Merge custom field values (convert to proper types)
    const custom_fields: Record<string, unknown> = {}
    for (const def of customFieldDefs) {
      const raw = customValues[def.key] ?? ''
      if (!raw) continue
      if (def.field_type === 'number') custom_fields[def.key] = Number(raw)
      else if (def.field_type === 'boolean') custom_fields[def.key] = raw === 'true'
      else custom_fields[def.key] = raw
    }

    try {
      if (isEditing) {
        const { error } = await supabase.from('leads').update({ ...payload, custom_fields }).eq('id', lead.id)
        if (error) throw new Error(error.message)
        toast.success('Lead atualizado com sucesso!')
      } else {
        const { error } = await supabase.from('leads').insert({
          ...payload, custom_fields, org_id: org!.id, source: 'manual', source_id: null,
        })
        if (error) throw new Error(error.message)
        toast.success('Lead adicionado com sucesso!')
      }
      onSuccess()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      <div className="relative flex w-[calc(100%-2rem)] max-w-[700px] max-h-[90dvh] rounded-3xl shadow-2xl overflow-hidden animate-scale-in">

        {/* ── Left Panel ── */}
        <div
          className="hidden sm:flex w-52 flex-shrink-0 flex-col p-6"
          style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
        >
          {/* Avatar preview */}
          <div className="flex flex-col items-center gap-2 mb-8 pt-2">
            <div className="w-16 h-16 rounded-2xl bg-brand-blue/20 flex items-center justify-center">
              {nameValue?.trim() ? (
                <span className="text-2xl font-black text-white">
                  {getInitials(nameValue)}
                </span>
              ) : (
                <User size={28} className="text-brand-blue/60" weight="fill" />
              )}
            </div>
            <p className="text-white font-bold text-sm text-center mt-1 leading-snug">
              {nameValue?.trim() || (isEditing ? 'Editar lead' : 'Novo lead')}
            </p>
            {emailValue && (
              <p className="text-white/40 text-[10px] text-center truncate max-w-full px-2">
                {emailValue}
              </p>
            )}
          </div>

          {/* Steps */}
          <div className="flex flex-col gap-4 flex-1">
            {STEPS.map((s, i) => {
              const done = i < step
              const active = i === step
              return (
                <div key={i} className="flex items-start gap-3">
                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-black flex-shrink-0 mt-0.5 transition-all duration-300 ${
                    done ? 'bg-brand-cyan text-[#050540]' :
                    active ? 'bg-white text-[#0A0A93]' :
                    'bg-white/10 text-white/30'
                  }`}>
                    {done ? <Check size={12} weight="bold" /> : i + 1}
                  </div>
                  <div>
                    <p className={`text-sm font-semibold transition-colors duration-300 ${
                      active ? 'text-white' : done ? 'text-white/60' : 'text-white/25'
                    }`}>{s.title}</p>
                    <p className={`text-[10px] transition-colors duration-300 ${
                      active ? 'text-white/50' : 'text-white/20'
                    }`}>{s.subtitle}</p>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Progress */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[9px] font-black text-white/30 uppercase tracking-widest">Progresso</span>
              <span className="text-[10px] text-white/50 font-semibold">Etapa {step + 1} de {STEPS.length}</span>
            </div>
            <div className="h-1 bg-white/10 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500 ease-out"
                style={{
                  width: `${((step + 1) / STEPS.length) * 100}%`,
                  background: 'linear-gradient(90deg, #008BFE, #09C0E0)',
                }}
              />
            </div>
          </div>
        </div>

        {/* ── Right Panel ── */}
        <div className="flex-1 flex flex-col bg-card min-w-0">
          {/* Header */}
          <div className="flex items-center justify-between px-7 pt-6 pb-5 border-b flex-shrink-0">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div className="w-5 h-5 rounded-md bg-brand-blue/10 flex items-center justify-center">
                  <StepIcon size={12} className="text-brand-blue" weight="fill" />
                </div>
                <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                  {isEditing ? 'Editar lead' : 'Novo lead'} · Etapa {step + 1}/{STEPS.length}
                </span>
              </div>
              <h3 className="text-lg font-bold">{STEPS[step].title}</h3>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={17} />
            </button>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto px-7 py-5 space-y-4">

            {/* ── Step 0: Identidade ── */}
            {step === 0 && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="name">Nome <span className="text-destructive">*</span></Label>
                  <div className="relative">
                    <User size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    <Input id="name" {...register('name')} placeholder="Nome da empresa ou pessoa" className="pl-9" autoFocus />
                  </div>
                  {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="email">Email</Label>
                    <div className="relative">
                      <EnvelopeSimple size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input id="email" type="email" {...register('email')} placeholder="contato@empresa.com" className="pl-9" />
                    </div>
                    {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="phone">Telefone</Label>
                    <div className="relative">
                      <Phone size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input id="phone" {...register('phone')} placeholder="(11) 99999-9999" className="pl-9" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="category">Categoria</Label>
                    <div className="relative">
                      <Buildings size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input id="category" {...register('category')} placeholder="Ex: Restaurante, Clínica..." className="pl-9" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="website">Website</Label>
                    <div className="relative">
                      <Globe size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input id="website" {...register('website')} placeholder="https://empresa.com" className="pl-9" />
                    </div>
                    {errors.website && <p className="text-xs text-destructive">{errors.website.message}</p>}
                  </div>
                </div>

                {/* CNPJ */}
                <div className="space-y-1.5">
                  <Label htmlFor="cnpj" className="text-xs font-medium text-muted-foreground">CNPJ</Label>
                  <Input
                    id="cnpj"
                    placeholder="00.000.000/0001-00"
                    {...register('cnpj')}
                    onChange={e => {
                      const raw = e.target.value.replace(/\D/g, '').slice(0, 14)
                      let f = raw
                      if (raw.length > 2)  f = raw.slice(0,2) + '.' + raw.slice(2)
                      if (raw.length > 5)  f = raw.slice(0,2) + '.' + raw.slice(2,5) + '.' + raw.slice(5)
                      if (raw.length > 8)  f = raw.slice(0,2) + '.' + raw.slice(2,5) + '.' + raw.slice(5,8) + '/' + raw.slice(8)
                      if (raw.length > 12) f = raw.slice(0,2) + '.' + raw.slice(2,5) + '.' + raw.slice(5,8) + '/' + raw.slice(8,12) + '-' + raw.slice(12)
                      e.target.value = f
                      register('cnpj').onChange(e)
                    }}
                  />
                </div>
              </>
            )}

            {/* ── Step 1: Detalhes ── */}
            {step === 1 && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="address">Endereço</Label>
                  <div className="relative">
                    <MapPin size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    <Input id="address" {...register('address')} placeholder="Rua, número, bairro" className="pl-9" autoFocus />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1.5">
                    <Label htmlFor="city">Cidade</Label>
                    <Input id="city" {...register('city')} placeholder="São Paulo" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="state">Estado</Label>
                    <Input id="state" {...register('state')} placeholder="SP" maxLength={2} className="uppercase" />
                    {errors.state && <p className="text-xs text-destructive">{errors.state.message}</p>}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="status">Status</Label>
                    <CustomSelect
                      value={watch('status') ?? 'novo'}
                      onValueChange={v => setValue('status', v, { shouldDirty: true })}
                      options={statusOptions}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="rating">Avaliação (0–5)</Label>
                    <div className="relative">
                      <Star size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input id="rating" type="number" step="0.1" min="0" max="5" {...register('rating')} placeholder="4.5" className="pl-9" />
                    </div>
                    {errors.rating && <p className="text-xs text-destructive">{errors.rating.message}</p>}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="tags">Tags</Label>
                  <TagPicker
                    value={tagsArray}
                    onChange={(tags) => setValue('tags', tags.join(', '), { shouldDirty: true })}
                    suggestions={tagSuggestions}
                    placeholder="Digite ou selecione tags..."
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Comece a digitar para ver tags já criadas. Enter ou vírgula cria uma nova.
                  </p>
                </div>
              </>
            )}

            {/* ── Step 2: Campos Personalizados ── */}
            {step === 2 && customFieldDefs.length > 0 && (
              <div className="space-y-4">
                {customFieldDefs.map(def => (
                  <div key={def.key} className="space-y-1.5">
                    <Label htmlFor={`cf-${def.key}`}>{def.name}</Label>
                    {def.field_type === 'boolean' ? (
                      <div className="flex gap-3">
                        {['true', 'false'].map(v => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setCustomValues(prev => ({ ...prev, [def.key]: v }))}
                            className={[
                              'flex-1 py-2 rounded-xl border text-sm font-medium transition-colors',
                              customValues[def.key] === v
                                ? 'bg-brand-navy text-white border-brand-navy'
                                : 'bg-background text-muted-foreground hover:border-brand-navy/30',
                            ].join(' ')}
                          >
                            {v === 'true' ? 'Sim' : 'Não'}
                          </button>
                        ))}
                      </div>
                    ) : def.field_type === 'select' && def.options ? (
                      <CustomSelect
                        value={customValues[def.key] ?? ''}
                        onValueChange={v => setCustomValues(prev => ({ ...prev, [def.key]: v }))}
                        options={[
                          { value: '', label: 'Selecione...' },
                          ...def.options.map(opt => ({ value: opt, label: opt })),
                        ]}
                      />
                    ) : (
                      <Input
                        id={`cf-${def.key}`}
                        type={def.field_type === 'number' ? 'number' : def.field_type === 'date' ? 'date' : 'text'}
                        value={customValues[def.key] ?? ''}
                        onChange={e => setCustomValues(prev => ({ ...prev, [def.key]: e.target.value }))}
                        placeholder={def.name}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}

            {error && (
              <div className="p-3 bg-destructive/10 text-destructive rounded-xl text-sm border border-destructive/20">
                {error}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="border-t px-7 py-4 flex items-center justify-between flex-shrink-0 bg-muted/5">
            <Button type="button" variant="ghost" onClick={onClose} className="text-muted-foreground">
              Cancelar
            </Button>
            <div className="flex gap-2">
              {step > 0 && (
                <Button type="button" variant="outline" onClick={() => { setError(null); setStep(step - 1) }}>
                  ← Voltar
                </Button>
              )}
              <Button type="button" disabled={isSubmitting} onClick={goNext} className="btn-shimmer">
                {isSubmitting ? (
                  <><CircleNotch size={14} className="animate-spin" /> Salvando...</>
                ) : step < STEPS.length - 1 ? (
                  <>Próximo →</>
                ) : (
                  <><Check size={14} weight="bold" /> {isEditing ? 'Salvar alterações' : 'Adicionar lead'}</>
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  , document.body)
}
