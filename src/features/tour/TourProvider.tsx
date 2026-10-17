import { createContext, useContext, type ReactNode } from 'react'
import { useTour } from './useTour'
import { TourSpotlight } from './components/TourSpotlight'

type TourContextValue = ReturnType<typeof useTour>
const TourContext = createContext<TourContextValue | null>(null)

export function TourProvider({ children }: { children: ReactNode }) {
  const tour = useTour()
  return (
    <TourContext.Provider value={tour}>
      {children}
      {/* key = id do passo: cada passo remonta o spotlight do zero (nova busca do alvo, bolha anima de novo,
          foco volta para "Próximo"), sem herdar retângulo nem modo do passo anterior. */}
      {tour.isActive && tour.currentStep && <TourSpotlight key={tour.currentStep.id} step={tour.currentStep} />}
    </TourContext.Provider>
  )
}

export function useTourContext() {
  const ctx = useContext(TourContext)
  if (!ctx) throw new Error('useTourContext precisa estar dentro de <TourProvider>')
  return ctx
}
