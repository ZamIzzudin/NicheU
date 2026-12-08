'use client';

import { X } from 'lucide-react';

export default function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-brown/40 p-4">
      <div className="card-xl max-h-[90vh] w-full max-w-2xl overflow-y-auto">
        <div className="sticky top-0 flex items-center justify-between border-b border-ink/10 bg-paper p-5">
          <h2 className="font-display text-xl font-bold text-brown">{title}</h2>
          <button onClick={onClose} className="icon-btn !h-10 !w-10" aria-label="Tutup">
            <X size={20} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}
