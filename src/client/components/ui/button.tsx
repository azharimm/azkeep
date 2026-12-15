import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/client/lib/utils'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border text-sm font-bold transition-[transform,box-shadow,background-color,border-color] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'border-transparent bg-accent text-on-accent shadow-[var(--shadow-accent)] hover:-translate-y-px hover:shadow-[var(--shadow)] active:translate-y-0',
        outline:
          'border-line-strong bg-card text-ink shadow-[var(--shadow-sm)] hover:-translate-y-px hover:border-line-strong hover:shadow-[var(--shadow)] active:translate-y-0',
        ghost:
          'border-transparent bg-transparent text-ink-soft shadow-none hover:bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] hover:text-ink',
        secondary: 'border-transparent bg-accent-soft text-accent-ink hover:bg-accent-soft/80',
        destructive: 'border-transparent bg-danger text-white shadow-[var(--shadow-sm)] hover:bg-danger/90',
        link: 'border-transparent bg-transparent p-0 text-accent shadow-none underline-offset-4 hover:underline',
      },
      size: {
        default: 'min-h-10 px-4 py-2',
        sm: 'min-h-8 rounded-sm px-3 text-xs',
        lg: 'min-h-12 px-6 text-[15px]',
        icon: 'size-10 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button'
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />
}
