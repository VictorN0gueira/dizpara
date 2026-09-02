import { Moon, Sun } from '@phosphor-icons/react'
import { useTheme } from '@/app/providers/ThemeContext'
import { cn } from '@/shared/lib/utils'

interface ThemeToggleProps {
  className?: string
}

export function ThemeToggle({ className }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme()
  const isDark = theme === 'dark'

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label={isDark ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
      className={cn(
        'flex w-16 h-8 p-1 rounded-full transition-colors duration-300 flex-shrink-0',
        isDark ? 'bg-zinc-950 border border-zinc-800' : 'bg-white border border-zinc-200',
        className,
      )}
    >
      <div className="flex justify-between items-center w-full">
        <div
          className={cn(
            'flex justify-center items-center w-6 h-6 rounded-full transition-transform duration-300',
            isDark ? 'translate-x-0 bg-zinc-800' : 'translate-x-8 bg-gray-200',
          )}
        >
          {isDark
            ? <Moon className="w-4 h-4 text-white" weight="regular" />
            : <Sun className="w-4 h-4 text-gray-700" weight="regular" />}
        </div>
        <div
          className={cn(
            'flex justify-center items-center w-6 h-6 rounded-full transition-transform duration-300',
            isDark ? 'bg-transparent' : '-translate-x-8',
          )}
        >
          {isDark
            ? <Sun className="w-4 h-4 text-gray-500" weight="regular" />
            : <Moon className="w-4 h-4 text-black" weight="regular" />}
        </div>
      </div>
    </button>
  )
}
