import type { Config } from 'tailwindcss';

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

/**
 * A colour family that reads CSS variables (US-161). `name` is what the class
 * says (bg-blue-600), `scale` the Street Sign scale it draws from; the values
 * are in src/index.css. A page on one of the older agent themes sets
 * --${name}-600 itself (src/styles/classic-look.css), which wins.
 */
const family = (name: string, scale: string) =>
  Object.fromEntries(
    STEPS.map((step) => [
      step,
      name === scale
        ? `rgb(var(--${scale}-${step}) / <alpha-value>)`
        : `rgb(var(--${name}-${step}, var(--${scale}-${step})) / <alpha-value>)`,
    ])
  );
const families = (scale: string, ...names: string[]) =>
  Object.fromEntries(names.map((name) => [name, family(name, scale)]));

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ...families('neutral', 'gray', 'slate'),
        ...families('brand', 'brand', 'green', 'emerald'),
        ...families('warn', 'amber', 'yellow', 'orange'),
        ...families('bad', 'red'),
        // Only for components that also draw an agent's own page, where an older
        // theme needs its blue and purple back. Everywhere else use brand-*;
        // scripts/check-look.mjs holds that line.
        ...families('brand', 'blue', 'indigo', 'sky', 'purple', 'pink'),
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        warning: {
          DEFAULT: 'hsl(var(--warning))',
          foreground: 'hsl(var(--warning-foreground))',
          border: 'hsl(var(--warning-border))',
        },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
      },
      fontWeight: {
        light: 'var(--weight-light, 400)',
        semibold: 'var(--weight-semibold, 700)',
        bold: 'var(--weight-bold, 800)',
      },
      // A card has a border, so it needs no shadow as well. Shadows are for what
      // floats: menus, dialogs, a card under the pointer.
      boxShadow: {
        sm: 'var(--shadow-sm, 0 0 #0000)',
        DEFAULT: 'var(--shadow, 0 0 #0000)',
        md: 'var(--shadow-md, 0 2px 6px -2px rgb(20 30 25 / 0.18))',
        lg: 'var(--shadow-lg, 0 6px 16px -6px rgb(20 30 25 / 0.24))',
        xl: 'var(--shadow-xl, 0 12px 28px -10px rgb(20 30 25 / 0.28))',
        '2xl': 'var(--shadow-2xl, 0 20px 44px -14px rgb(20 30 25 / 0.35))',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        // Fade animations
        'fade-in': {
          '0%': {
            opacity: '0',
            transform: 'translateY(10px)',
          },
          '100%': {
            opacity: '1',
            transform: 'translateY(0)',
          },
        },
        'fade-out': {
          '0%': {
            opacity: '1',
            transform: 'translateY(0)',
          },
          '100%': {
            opacity: '0',
            transform: 'translateY(10px)',
          },
        },
        // Slide animations
        'slide-in-right': {
          '0%': { transform: 'translateX(100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        'slide-in-left': {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        'slide-in-up': {
          '0%': { transform: 'translateY(100%)' },
          '100%': { transform: 'translateY(0)' },
        },
        'slide-in-down': {
          '0%': { transform: 'translateY(-100%)' },
          '100%': { transform: 'translateY(0)' },
        },
        // Scale animations
        'scale-in': {
          '0%': {
            transform: 'scale(0.95)',
            opacity: '0',
          },
          '100%': {
            transform: 'scale(1)',
            opacity: '1',
          },
        },
        'scale-out': {
          '0%': { transform: 'scale(1)', opacity: '1' },
          '100%': { transform: 'scale(0.95)', opacity: '0' },
        },
        // Accordion animations
        'accordion-down': {
          from: { height: '0', opacity: '0' },
          to: { height: 'var(--radix-accordion-content-height)', opacity: '1' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)', opacity: '1' },
          to: { height: '0', opacity: '0' },
        },
        // Shimmer loading animation
        shimmer: {
          '0%': { backgroundPosition: '-1000px 0' },
          '100%': { backgroundPosition: '1000px 0' },
        },
        // Pulse glow
        'pulse-glow': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.5' },
        },
      },
      animation: {
        // Basic animations
        'fade-in': 'fade-in 0.3s ease-out',
        'fade-out': 'fade-out 0.3s ease-out',
        'slide-in-right': 'slide-in-right 0.3s ease-out',
        'slide-in-left': 'slide-in-left 0.3s ease-out',
        'slide-in-up': 'slide-in-up 0.3s ease-out',
        'slide-in-down': 'slide-in-down 0.3s ease-out',
        'scale-in': 'scale-in 0.2s ease-out',
        'scale-out': 'scale-out 0.2s ease-out',
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
        shimmer: 'shimmer 2s linear infinite',
        'pulse-glow': 'pulse-glow 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
