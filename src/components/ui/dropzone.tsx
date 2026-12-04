'use client';
import * as React from 'react';
import { Camera, Upload } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';

/** Drag-and-drop area with file picker and (on phones) direct camera capture. */
export function Dropzone({ onFiles, accept = 'application/pdf,image/*,.txt,.doc,.docx,.xls,.xlsx,.csv', multiple = true, camera = true, label = 'Drop files here', hint, className }: {
  onFiles: (files: File[]) => void; accept?: string; multiple?: boolean; camera?: boolean; label?: string; hint?: string; className?: string;
}) {
  const [over, setOver] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const camRef = React.useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => { if (list?.length) onFiles(Array.from(list)); };
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}
      className={cn('flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors', over ? 'border-primary bg-primary/5' : 'border-border', className)}
    >
      <Upload className="size-6 text-muted-foreground" aria-hidden />
      <div>
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload />Choose file{multiple ? 's' : ''}</Button>
        {camera && <Button type="button" variant="outline" size="sm" onClick={() => camRef.current?.click()}><Camera />Take photo</Button>}
      </div>
      <input ref={fileRef} type="file" accept={accept} multiple={multiple} className="sr-only" tabIndex={-1} onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      {camera && <input ref={camRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} onChange={(e) => { take(e.target.files); e.target.value = ''; }} />}
    </div>
  );
}
