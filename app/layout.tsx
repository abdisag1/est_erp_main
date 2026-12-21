import type { Metadata } from 'next'
import { Outfit } from 'next/font/google'
import './globals.css'

// Brand typeface is Gilroy (commercial). Outfit, a free geometric sans with
// near-identical proportions, stands in until a Gilroy web licence is added:
// then put the .woff2 files in app/fonts and switch to next/font/local with
// variable '--font-brand'.
const brandFont = Outfit({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700', '800'],
  variable: '--font-brand',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'EverSpark ERP',
  description: 'Internal ERP system for EverSpark Technologies PLC',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${brandFont.variable} h-full antialiased`}
      suppressHydrationWarning
      data-theme="forest"
    >
      {/* Inline script prevents flash of unstyled theme on load */}
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('es-theme');if(['forest','dark'].includes(t))document.documentElement.setAttribute('data-theme',t)}catch(e){}})()`,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  )
}
