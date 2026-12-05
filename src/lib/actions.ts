'use client';
import { addMonths } from 'date-fns';
import { supabase } from './supabase/client';
import type { Task } from './types';
import { nextOccurrence } from './domain/recurrence';
import { iso } from './domain/dates';

/** Mark a task done. A recurring task spawns its next occurrence exactly once (unique index guards double clicks). */
export async function completeTask(task: Task, done = true): Promise<{ next?: Task }> {
  const db = supabase();
  const { error } = await db.from('tasks').update({ status: done ? 'done' : 'todo' }).eq('id', task.id);
  if (error) throw error;
  if (!done || !task.recurrence || !task.due_at) return {};
  const nextDue = nextOccurrence(task.recurrence, new Date(task.due_at), new Date(task.due_at));
  if (!nextDue) return {};
  const { data, error: e2 } = await db
    .from('tasks')
    .insert({
      workspace_id: task.workspace_id, project_id: task.project_id, category_id: task.category_id, title: task.title, notes: task.notes,
      priority: task.priority, due_at: nextDue.toISOString(), due_all_day: task.due_all_day, recurrence: task.recurrence,
      recurrence_source: task.recurrence_source ?? task.id, position: task.position,
      checklist: task.checklist.map((c) => ({ ...c, done: false })),
    })
    .select()
    .single();
  if (e2 && e2.code !== '23505') throw e2;
  return { next: data as Task | undefined };
}

export function defaultEndOfTerm(start: string, months: number): string {
  return iso(addMonths(new Date(start + 'T00:00:00'), months));
}

/** SHA-256 of a file, hex. Used to avoid uploading the same document twice. */
export async function sha256(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function safeFileName(name: string): string {
  return name.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').slice(-120) || 'file';
}

export interface UploadResult { id: string; storage_path: string; duplicate: boolean }

/** Upload an original file to the private bucket and create its document row. Originals are never modified. */
export async function uploadDocument(file: File, workspaceId: string, meta: { title?: string; doc_type?: string; folder_id?: string | null; tags?: string[]; ocr_text?: string | null; ocr_engine?: string | null; replaces_id?: string | null; version?: number } = {}): Promise<UploadResult> {
  const db = supabase();
  const hash = await sha256(file);
  const existing = await db.from('documents').select('id, storage_path').eq('workspace_id', workspaceId).eq('sha256', hash).maybeSingle();
  if (existing.data) return { id: existing.data.id, storage_path: existing.data.storage_path, duplicate: true };
  const path = `${workspaceId}/${crypto.randomUUID()}/${safeFileName(file.name)}`;
  const up = await db.storage.from('documents').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (up.error) throw up.error;
  const { data, error } = await db
    .from('documents')
    .insert({
      workspace_id: workspaceId, folder_id: meta.folder_id ?? null, title: meta.title || file.name.replace(/\.[^.]+$/, ''), doc_type: meta.doc_type ?? 'other',
      storage_path: path, file_name: file.name, mime_type: file.type || 'application/octet-stream', size_bytes: file.size, sha256: hash,
      tags: meta.tags ?? [], ocr_text: meta.ocr_text ?? null, ocr_engine: meta.ocr_engine ?? null,
      ...(meta.replaces_id ? { replaces_id: meta.replaces_id, version: meta.version ?? 2 } : {}),   // versions need migration 008
    })
    .select('id, storage_path')
    .single();
  if (error) {
    await db.storage.from('documents').remove([path]);
    throw error;
  }
  return { id: data.id, storage_path: data.storage_path, duplicate: false };
}

export async function linkDocument(documentId: string, target: { task_id?: string; transaction_id?: string; contract_id?: string; event_id?: string }) {
  const { error } = await supabase().from('document_links').insert({ document_id: documentId, ...target });
  if (error && error.code !== '23505') throw error;
}

export async function signedUrl(path: string, download = false): Promise<string> {
  const { data, error } = await supabase().storage.from('documents').createSignedUrl(path, 60 * 10, download ? { download: true } : undefined);
  if (error) throw error;
  return data.signedUrl;
}
