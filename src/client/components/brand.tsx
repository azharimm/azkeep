import { cn } from '@/client/lib/utils'

/**
 * Official AzKeep lockup in both official variants. CSS shows one depending on
 * the `.dark` class on <html>, so the mark stays crisp without JS re-rendering.
 */
export function BrandLockup({ className }: { className?: string }) {
  return (
    <span className={cn('brand-lockup', className)}>
      <img
        className="brand-for-light"
        src="/brand/lockup-light.svg"
        alt=""
        width={142}
        height={34}
      />
      <img
        className="brand-for-dark"
        src="/brand/lockup-dark.svg"
        alt=""
        width={142}
        height={34}
      />
    </span>
  )
}
