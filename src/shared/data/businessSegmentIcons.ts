import type { Icon } from '@phosphor-icons/react'
import {
  Calculator, Scales, Stethoscope, Briefcase, Heart, Brain, House, Megaphone,
  GraduationCap, ForkKnife, Ruler, Barbell, Sparkle, PawPrint, HardHat,
  ShieldCheck, ShoppingBag, Confetti, PencilSimple, Code,
} from '@phosphor-icons/react'

export const BUSINESS_SEGMENT_ICONS: Record<string, Icon> = {
  contador: Calculator,
  advogado: Scales,
  dentista: Stethoscope,
  consultor: Briefcase,
  medico: Heart,
  psicologo: Brain,
  imobiliaria: House,
  agencia: Megaphone,
  escola: GraduationCap,
  nutricionista: ForkKnife,
  arquiteto: Ruler,
  personal: Barbell,
  estetica: Sparkle,
  petshop: PawPrint,
  construcao: HardHat,
  seguros: ShieldCheck,
  ecommerce: ShoppingBag,
  eventos: Confetti,
  desenvolvedor: Code,
  outro: PencilSimple,
}

export const DEFAULT_SEGMENT_ICON: Icon = Briefcase
