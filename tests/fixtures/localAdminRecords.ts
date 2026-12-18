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

export type QueryDocumentSnapshot = { id: string; data: () => Record<string, unknown> };
export type DocumentReference = { id: string; path: string };
export type DocumentData = Record<string, unknown>;
export type Transaction = {
  get: (ref: unknown) => Promise<unknown>;
  set: (ref: unknown, data: unknown) => unknown;
  update: (ref: unknown, data: unknown) => unknown;
  delete: (ref: unknown) => unknown;
  create?: (ref: unknown, data: unknown) => unknown;
};
