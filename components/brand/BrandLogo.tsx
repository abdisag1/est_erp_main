import Image from 'next/image'
import { cn } from '@/lib/utils'

/**
 * The EverSpark logo, from the brand guideline's logo assets (July 2026).
 * - "color":   full colour (Dark Teal mark, Deep Green "everspark", Warm Gold
 *              "technologies") — for white / light backgrounds.
 * - "on-dark": Dark Teal mark with white type — for the Deep Green sidebar
 *              and other dark backgrounds.
 * Never stretch, recolour, rotate or add effects (brand guideline, p. 10):
 * size it by height only and leave clear space around it.
 */
const LOGOS = {
  color: '/brand/everspark-logo.png',
  'on-dark': '/brand/everspark-logo-on-dark.png',
} as const
const RATIO = 640 / 107

export function BrandLogo({
  variant = 'color',
  height = 28,
  className,
  eager = false,
}: {
  variant?: keyof typeof LOGOS
  height?: number
  className?: string
  /** Load immediately (above the fold, e.g. the sign-in card). */
  eager?: boolean
}) {
  return (
    <Image
      src={LOGOS[variant]}
      alt="EverSpark Technologies"
      width={Math.round(height * RATIO)}
      height={height}
      loading={eager ? 'eager' : undefined}
      className={cn('select-none', className)}
      style={{ height, width: 'auto' }}
    />
  )
}

/** Logo above a product label, used on the sign-in / approval / reset pages. */
export function AuthBrand({ subtitle = 'ERP System', centered = false }: { subtitle?: string; centered?: boolean }) {
  return (
    <div className={cn('mb-8', centered && 'flex flex-col items-center')}>
      <BrandLogo height={34} eager />
      <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em]" style={{ color: 'var(--brand-deep-green)' }}>
        {subtitle}
      </p>
    </div>
  )
}
