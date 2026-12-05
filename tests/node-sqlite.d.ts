declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): {
      run(...values: any[]): { changes: number | bigint; lastInsertRowid: number | bigint };
      all(...values: any[]): unknown[];
      get(...values: any[]): unknown;
    };
    close(): void;
  }
}
