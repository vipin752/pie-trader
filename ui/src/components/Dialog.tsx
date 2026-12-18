import React, { useEffect, useRef } from 'react';

/** A pop-up in front of the page. The browser keeps the keyboard inside it; Escape closes it. */
export const Dialog: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md card p-6 text-ink shadow-xl backdrop:bg-slate-950/60"
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 className="text-base font-bold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 -mt-2 min-h-[44px] min-w-[44px] text-xl cursor-pointer">×</button>
      </div>
      {children}
    </dialog>
  );
};
