import fs from "node:fs";
import path from "node:path";

// One record per store, kept in a JSON file readable by your user only.
// The starter keeps the stores' tokens and settings this way. In
// production, keep them in your database.
export class JsonRecords<T> {
  constructor(private readonly file: string) {}

  get(storeId: string): T | undefined {
    return this.readAll()[storeId];
  }

  set(storeId: string, record: T): void {
    const all = this.readAll();
    all[storeId] = record;
    this.writeAll(all);
  }

  remove(storeId: string): boolean {
    const all = this.readAll();
    if (!(storeId in all)) return false;
    delete all[storeId];
    this.writeAll(all);
    return true;
  }

  private readAll(): Record<string, T> {
    // No prototype, so a store id such as "__proto__" is just a key.
    const all = Object.create(null) as Record<string, T>;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return all;
      throw err;
    }
    return Object.assign(all, JSON.parse(raw));
  }

  private writeAll(all: Record<string, T>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    // Write a new file and move it in place, so a crash never leaves half a file.
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
