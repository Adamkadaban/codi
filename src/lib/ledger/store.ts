/** One permanent record. Nobody can change its value; the operator can only disable it, which is visible. */
export interface LedgerRecord {
  id: string;
  enabled: boolean;
  /** Null when the record is disabled and so cannot be read. */
  value: string | null;
}

/** An append-only list shared by every copy of a deployment, including copies made by the operator. */
export interface LedgerStore {
  read(): Promise<LedgerRecord[]>;
  append(value: string): Promise<LedgerRecord>;
}
