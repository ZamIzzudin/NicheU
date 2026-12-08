import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Niche Daily',
  description: 'Partner AI WhatsApp agent dashboard',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#11100E' },
    { media: '(prefers-color-scheme: light)', color: '#FBF3E7' },
  ],
};

// Set tema SEBELUM paint — hindari kedip (default: dark)
const themeInit = `(function(){try{var t=localStorage.getItem('niche-theme');var d=document.documentElement;d.classList.add('dark');if(t==='light'){d.classList.remove('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="bg-cream text-ink">{children}</body>
    </html>
  );
}
