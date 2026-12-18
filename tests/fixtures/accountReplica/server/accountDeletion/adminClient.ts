import type { DocumentSnapshot, QueryDocumentSnapshot, Transaction } from '../../../localAdminRecords.js';

export interface AdminQuery {
  id: string;
  doc(id?: string): AdminDocument;
  where(field: unknown, op: string, value: unknown): AdminQuery;
  orderBy(field: unknown, direction?: string): AdminQuery;
  select(...fields: unknown[]): AdminQuery;
  limit(count: number): AdminQuery;
  startAfter(cursor: unknown): AdminQuery;
  get(): Promise<{ docs: QueryDocumentSnapshot[]; size: number; empty: boolean }>;
  listDocuments(): Promise<AdminDocument[]>;
}

export interface AdminDocument {
  id: string;
  path: string;
  get(): Promise<DocumentSnapshot>;
  set(data: unknown, options?: unknown): Promise<unknown>;
  update(data: unknown): Promise<unknown>;
  delete(): Promise<unknown>;
  create(data: unknown): Promise<unknown>;
  collection(name: string): AdminQuery;
  listCollections(): Promise<AdminQuery[]>;
}

export interface AdminDatabase {
  collection(name: string): AdminQuery;
  runTransaction<T>(update: (transaction: Transaction) => Promise<T>): Promise<T>;
  batch(): {
    set(ref: unknown, data: unknown, options?: unknown): unknown;
    update(ref: unknown, data: unknown): unknown;
    delete(ref: unknown): unknown;
    commit(): Promise<void>;
  };
  getAll(...refs: unknown[]): Promise<DocumentSnapshot[]>;
}

export interface AdminIdentity {
  revokeRefreshTokens(uid: string): Promise<void>;
  deleteUser(uid: string): Promise<void>;
  getUser(uid: string): Promise<{ uid: string; email?: string }>;
}

export function adminAuth(): AdminIdentity {
  throw new Error('Account admin client is not configured.');
}

export function adminDb(): AdminDatabase {
  throw new Error('Account admin client is not configured.');
}
