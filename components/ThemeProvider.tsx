'use client'

import { createContext, useContext, useEffect, useState, useCallback } from 'react'

export type Theme = 'forest' | 'dark'

export const THEMES: {
  id: Theme
  label: string
  description: string
  primary: string
  sidebar: string
  accent: string
  dark?: boolean
}[] = [
  // Brand guideline palette: Deep Green, Dark Teal, Warm Gold.
  { id: 'forest', label: 'EverSpark', description: 'Brand colours — default',      primary: '#109589', sidebar: '#134E4A', accent: '#BFAB30' },
  { id: 'dark',   label: 'Dark Mode', description: 'Brand colours on a dark background', primary: '#109589', sidebar: '#071513', accent: '#BFAB30', dark: true },
]

const ThemeCtx = createContext<{ theme: Theme; setTheme: (t: Theme) => void }>({
  theme: 'forest',
  setTheme: () => {},
})

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>('forest')

  useEffect(() => {
    const saved = localStorage.getItem('es-theme') as Theme | null
    if (saved && THEMES.some((t) => t.id === saved)) {
      apply(saved)
      setThemeState(saved)
    }
  }, [])

  const setTheme = useCallback((t: Theme) => {
    apply(t)
    setThemeState(t)
    localStorage.setItem('es-theme', t)
  }, [])

  return <ThemeCtx.Provider value={{ theme, setTheme }}>{children}</ThemeCtx.Provider>
}

function apply(t: Theme) {
  document.documentElement.setAttribute('data-theme', t)
}

export const useTheme = () => useContext(ThemeCtx)
