/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        cream: 'rgb(var(--cream) / <alpha-value>)',
        'cream-deep': 'rgb(var(--cream-deep) / <alpha-value>)',
        paper: 'rgb(var(--paper) / <alpha-value>)',
        ink: 'rgb(var(--ink) / <alpha-value>)',
        'ink-soft': 'rgb(var(--ink-soft) / <alpha-value>)',
        brown: 'rgb(var(--brown) / <alpha-value>)',
        'brown-soft': 'rgb(var(--brown-soft) / <alpha-value>)',
        sage: 'rgb(var(--sage) / <alpha-value>)',
        'sage-deep': 'rgb(var(--sage-deep) / <alpha-value>)',
        'sage-pale': 'rgb(var(--sage-pale) / <alpha-value>)',
        coral: 'rgb(var(--coral) / <alpha-value>)',
        'coral-pale': 'rgb(var(--coral-pale) / <alpha-value>)',
        'coral-ink': 'rgb(var(--coral-ink) / <alpha-value>)',
        mustard: 'rgb(var(--mustard) / <alpha-value>)',
        'mustard-pale': 'rgb(var(--mustard-pale) / <alpha-value>)',
        'mustard-ink': 'rgb(var(--mustard-ink) / <alpha-value>)',
        lavender: 'rgb(var(--lavender) / <alpha-value>)',
        'lavender-pale': 'rgb(var(--lavender-pale) / <alpha-value>)',
        'lavender-ink': 'rgb(var(--lavender-ink) / <alpha-value>)',
      },
      fontFamily: {
        display: ['"Baloo 2"', 'cursive', 'sans-serif'],
        body: ['Poppins', 'sans-serif'],
      },
      borderRadius: {
        md: '16px',
        lg: '24px',
        xl: '32px',
        pill: '999px',
      },
      boxShadow: {
        soft: '0 20px 40px -20px rgba(var(--shadow-rgb) / 0.25)',
        'soft-sm': '0 10px 22px -12px rgba(var(--shadow-rgb) / 0.35)',
        fab: '0 12px 24px -10px rgba(var(--sage) / 0.6)',
      },
      transitionProperty: { sidebar: 'width, padding, transform' },
    },
  },
  plugins: [],
};
