// Taxonomia de segmento/sub-segmento de negócio, usada pelo seletor em
// Settings.tsx e OnboardingChecklist.tsx, e para montar o contexto de
// negócio enviado às 3 Edge Functions de qualificação por IA. Espelhado
// (mesmo conteúdo) em supabase/functions/_shared/business-segments.ts —
// runtimes diferentes (browser vs Deno) não compartilham import direto,
// mesmo padrão já usado por AiNoteEntry (database.ts <-> ai-notes.ts).
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
export interface BusinessSegmentOption {
  key: string
  label: string
  subOptions: { key: string; label: string }[]
}

export const BUSINESS_SEGMENTS: BusinessSegmentOption[] = [
  { key: 'contador', label: 'Contador', subOptions: [
    { key: 'pessoa_fisica', label: 'Pessoa Física' },
    { key: 'pessoa_juridica', label: 'Pessoa Jurídica' },
    { key: 'fiscal_tributario', label: 'Fiscal/Tributário' },
    { key: 'folha_rh', label: 'Folha de Pagamento/RH' },
    { key: 'consultoria_financeira', label: 'Consultoria Financeira' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'advogado', label: 'Advogado', subOptions: [
    { key: 'trabalhista', label: 'Trabalhista' },
    { key: 'civel', label: 'Cível' },
    { key: 'tributario', label: 'Tributário' },
    { key: 'empresarial', label: 'Empresarial' },
    { key: 'familia', label: 'Família' },
    { key: 'criminal', label: 'Criminal' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'dentista', label: 'Dentista/Clínica Odontológica', subOptions: [
    { key: 'ortodontia', label: 'Ortodontia' },
    { key: 'implantodontia', label: 'Implantodontia' },
    { key: 'estetica_dental', label: 'Estética Dental' },
    { key: 'odontopediatria', label: 'Odontopediatria' },
    { key: 'clinica_geral', label: 'Clínica Geral' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'consultor', label: 'Consultor de Negócios', subOptions: [
    { key: 'gestao_estrategia', label: 'Gestão/Estratégia' },
    { key: 'marketing', label: 'Marketing' },
    { key: 'rh', label: 'RH' },
    { key: 'vendas', label: 'Vendas' },
    { key: 'financeiro', label: 'Financeiro' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'medico', label: 'Médico/Clínica', subOptions: [
    { key: 'clinica_geral', label: 'Clínica Geral' },
    { key: 'especialidades', label: 'Especialidades' },
    { key: 'pediatria', label: 'Pediatria' },
    { key: 'ginecologia', label: 'Ginecologia' },
    { key: 'ortopedia', label: 'Ortopedia' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'psicologo', label: 'Psicólogo/Terapeuta', subOptions: [
    { key: 'individual', label: 'Individual' },
    { key: 'casal_familia', label: 'Casal/Família' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'coaching', label: 'Coaching' },
    { key: 'psiquiatria', label: 'Psiquiatria' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'imobiliaria', label: 'Imobiliária/Corretor', subOptions: [
    { key: 'residencial', label: 'Residencial' },
    { key: 'comercial', label: 'Comercial' },
    { key: 'locacao', label: 'Locação' },
    { key: 'lancamentos', label: 'Lançamentos' },
    { key: 'terrenos_rural', label: 'Terrenos/Rural' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'agencia', label: 'Agência de Marketing', subOptions: [
    { key: 'trafego_pago', label: 'Tráfego Pago' },
    { key: 'redes_sociais', label: 'Redes Sociais' },
    { key: 'branding_design', label: 'Branding/Design' },
    { key: 'seo', label: 'SEO' },
    { key: 'producao_conteudo', label: 'Produção de Conteúdo' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'escola', label: 'Escola/Curso', subOptions: [
    { key: 'idiomas', label: 'Idiomas' },
    { key: 'reforco_escolar', label: 'Reforço Escolar' },
    { key: 'tecnico_profissionalizante', label: 'Técnico/Profissionalizante' },
    { key: 'superior_pos', label: 'Superior/Pós' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'nutricionista', label: 'Nutricionista', subOptions: [
    { key: 'emagrecimento', label: 'Emagrecimento' },
    { key: 'esportiva', label: 'Esportiva' },
    { key: 'clinica', label: 'Clínica' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'estetica', label: 'Estética' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'arquiteto', label: 'Arquiteto/Design de Interiores', subOptions: [
    { key: 'residencial', label: 'Residencial' },
    { key: 'comercial', label: 'Comercial' },
    { key: 'paisagismo', label: 'Paisagismo' },
    { key: 'design_interiores', label: 'Design de Interiores' },
    { key: 'reforma', label: 'Reforma' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'personal', label: 'Personal/Academia', subOptions: [
    { key: 'musculacao', label: 'Musculação' },
    { key: 'funcional', label: 'Funcional' },
    { key: 'emagrecimento', label: 'Emagrecimento' },
    { key: 'reabilitacao', label: 'Reabilitação' },
    { key: 'aulas_coletivas', label: 'Aulas Coletivas' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'estetica', label: 'Estética/Beleza', subOptions: [
    { key: 'salao_beleza', label: 'Salão de Beleza' },
    { key: 'clinica_estetica', label: 'Clínica de Estética' },
    { key: 'spa_bem_estar', label: 'Spa/Bem-estar' },
    { key: 'barbearia', label: 'Barbearia' },
    { key: 'nail_design', label: 'Nail Design' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'petshop', label: 'Pet Shop/Veterinária', subOptions: [
    { key: 'clinica_veterinaria', label: 'Clínica Veterinária' },
    { key: 'banho_tosa', label: 'Banho e Tosa' },
    { key: 'adestramento', label: 'Adestramento' },
    { key: 'hotel_creche_pet', label: 'Hotel/Creche Pet' },
    { key: 'loja_produtos', label: 'Loja de Produtos' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'construcao', label: 'Construção/Reforma', subOptions: [
    { key: 'construcao_civil', label: 'Construção Civil' },
    { key: 'reforma_residencial', label: 'Reforma Residencial' },
    { key: 'eletrica_hidraulica', label: 'Elétrica/Hidráulica' },
    { key: 'pintura', label: 'Pintura' },
    { key: 'marcenaria', label: 'Marcenaria' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'seguros', label: 'Corretora de Seguros', subOptions: [
    { key: 'seguro_auto', label: 'Seguro Auto' },
    { key: 'seguro_saude_vida', label: 'Seguro Saúde/Vida' },
    { key: 'seguro_empresarial', label: 'Seguro Empresarial' },
    { key: 'seguro_residencial', label: 'Seguro Residencial' },
    { key: 'consorcio', label: 'Consórcio' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'ecommerce', label: 'Loja/E-commerce', subOptions: [
    { key: 'moda_vestuario', label: 'Moda/Vestuário' },
    { key: 'eletronicos', label: 'Eletrônicos' },
    { key: 'casa_decoracao', label: 'Casa/Decoração' },
    { key: 'alimentos', label: 'Alimentos' },
    { key: 'variedades', label: 'Variedades' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'eventos', label: 'Buffet/Eventos', subOptions: [
    { key: 'casamentos', label: 'Casamentos' },
    { key: 'aniversario_infantil', label: 'Aniversários/Infantil' },
    { key: 'corporativo', label: 'Corporativo' },
    { key: 'formaturas', label: 'Formaturas' },
    { key: 'decoracao', label: 'Decoração' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'desenvolvedor', label: 'Desenvolvedor/Tecnologia', subOptions: [
    { key: 'frontend', label: 'Frontend' },
    { key: 'backend', label: 'Backend' },
    { key: 'mobile', label: 'Mobile' },
    { key: 'devops_infraestrutura', label: 'DevOps/Infraestrutura' },
    { key: 'automacao_ia', label: 'Automação/IA' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'outro', label: 'Outro', subOptions: [] },
]
