import { Moon, Sun } from 'lucide-react'

const THEME_KEY = 'dasichatda:theme'
export type Theme = 'white' | 'black'

export default function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  const black = theme === 'black'

  function toggleTheme() {
    const next: Theme = black ? 'white' : 'black'
    document.documentElement.dataset.theme = next
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'black' ? '#0b0c0d' : '#fafaf9')
    onChange(next)
    try { localStorage.setItem(THEME_KEY, next) } catch { /* The current tab can still change theme. */ }
  }

  return <button type="button" className="icon-button theme-toggle" aria-label="블랙 테마"
    aria-pressed={black} title={black ? '화이트 테마로 전환' : '블랙 테마로 전환'} onClick={toggleTheme}>
    {black ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
  </button>
}
