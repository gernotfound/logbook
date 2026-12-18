export class Timestamp {
  private constructor(readonly millis: number) {}

  static now(): Timestamp {
    return new Timestamp(Date.now());
  }

  static fromMillis(millis: number): Timestamp {
    return new Timestamp(millis);
  }

  static fromDate(date: Date): Timestamp {
    return new Timestamp(date.getTime());
  }

  toMillis(): number {
    return this.millis;
  }

  toDate(): Date {
    return new Date(this.millis);
  }

  isEqual(other: Timestamp): boolean {
    return other instanceof Timestamp && other.millis === this.millis;
  }
}

const deleteSentinel = Symbol('delete-field');

export class FieldValue {
  private constructor(readonly kind: symbol) {}

  static delete(): FieldValue {
    return new FieldValue(deleteSentinel);
  }
}

export class FieldPath {
  private constructor(readonly kind: 'document-id') {}

  static documentId(): FieldPath {
    return new FieldPath('document-id');
  }
}

export type QueryDocumentSnapshot = { id: string; ref: DocumentReference; data: () => any };
export type DocumentReference = { id: string; path: string; get?: () => Promise<DocumentSnapshot> };
export type DocumentData = { [field: string]: any };
export type DocumentSnapshot = {
  exists: boolean;
  id: string;
  ref: DocumentReference;
  data: () => any;
};
export type Transaction = {
  get: (ref: unknown) => Promise<DocumentSnapshot>;
  set: (ref: unknown, data: unknown, options?: unknown) => unknown;
  update: (ref: unknown, data: unknown) => unknown;
  delete: (ref: unknown) => unknown;
  create: (ref: unknown, data: unknown) => unknown;
};
