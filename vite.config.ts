import path from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Sem manualChunks: o split automático do Vite mantém os vendors usados só em
  // rotas lazy (recharts→Dashboard, @dnd-kit→Pipeline) DENTRO dos chunks dessas
  // rotas — não são pré-carregados na /auth nem no 1º paint da landing.
  // O formato-objeto de manualChunks colocava esses ~577kb no modulepreload da
  // entrada; o formato-função criava dependência circular entre vendors. O
  // padrão do Vite é o mais correto e seguro aqui.
})
