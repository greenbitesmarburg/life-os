import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ColorName } from './types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function colorVar(name: ColorName | string | null | undefined): string {
  return `var(--c-${name ?? 'slate'})`;
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function errorMessage(e: unknown): string {
  if (!e) return 'Unknown error';
  if (typeof e === 'string') return e;
  if (typeof e === 'object' && 'message' in e) {
    const msg = String((e as { message: unknown }).message);
    if (/duplicate key value.*transactions_invoice_once/.test(msg)) return 'This invoice is already recorded (same supplier and invoice number).';
    if (/duplicate key value.*documents_workspace_id_sha256/.test(msg)) return 'This exact file is already in this workspace.';
    if (/duplicate key value.*categories_workspace_id_scope_name/.test(msg)) return 'A category with this name already exists.';
    if (/violates row-level security/.test(msg)) return 'You do not have permission to change this workspace.';
    return msg;
  }
  return 'Something went wrong';
}
