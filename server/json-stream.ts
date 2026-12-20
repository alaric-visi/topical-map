/**
 * Reads a JSON object as it streams in and hands back each complete item of
 * chosen top-level arrays (and the values of top-level string fields) as soon
 * as it closes, so the map can grow branch by branch instead of all at once.
 */
export type StreamEvent = { kind: 'item'; field: string; item: unknown } | { kind: 'string'; field: string; value: string };

export class JsonItemStream {
  private buf = '';
  private pos = 0;
  private depth = 0;
  private inString = false;
  private escape = false;
  private stringStart = -1;
  private lastKey: string | null = null;
  private currentKey: string | null = null;
  private expectValue = false;
  private arrayField: string | null = null;
  private itemStart = -1;

  constructor(private readonly arrayFields: string[]) {}

  push(chunk: string): StreamEvent[] {
    const out: StreamEvent[] = [];
    this.buf += chunk;
    for (; this.pos < this.buf.length; this.pos++) {
      const c = this.buf[this.pos];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === '\\') this.escape = true;
        else if (c === '"') {
          this.inString = false;
          this.onStringEnd(out);
        }
        continue;
      }
      if (c === '"') {
        this.inString = true;
        this.stringStart = this.pos;
      } else if (c === '{' || c === '[') {
        this.depth++;
        if (c === '[' && this.depth === 2 && this.expectValue && this.currentKey && this.arrayFields.includes(this.currentKey)) {
          this.arrayField = this.currentKey;
        } else if (c === '{' && this.arrayField && this.depth === 3) {
          this.itemStart = this.pos;
        }
        if (this.depth === 2) this.expectValue = false;
      } else if (c === '}' || c === ']') {
        if (c === '}' && this.arrayField && this.depth === 3 && this.itemStart >= 0) {
          const raw = this.buf.slice(this.itemStart, this.pos + 1);
          this.itemStart = -1;
          try {
            out.push({ kind: 'item', field: this.arrayField, item: JSON.parse(raw) });
          } catch {
            // A malformed item is skipped; the rest of the stream still parses.
          }
        } else if (c === ']' && this.arrayField && this.depth === 2) {
          this.arrayField = null;
        }
        this.depth--;
      } else if (c === ':' && this.depth === 1) {
        this.currentKey = this.lastKey;
        this.expectValue = true;
      } else if (c === ',' && this.depth === 1) {
        this.currentKey = null;
        this.expectValue = false;
      }
    }
    this.compact();
    return out;
  }

  private onStringEnd(out: StreamEvent[]) {
    if (this.depth !== 1) return;
    let value: string;
    try {
      value = JSON.parse(this.buf.slice(this.stringStart, this.pos + 1)) as string;
    } catch {
      return;
    }
    if (this.expectValue && this.currentKey) {
      out.push({ kind: 'string', field: this.currentKey, value });
      this.expectValue = false;
    } else {
      this.lastKey = value;
    }
  }

  /** Drops text that has been fully consumed so long streams don't grow the buffer. */
  private compact() {
    const keepFrom = this.itemStart >= 0 ? this.itemStart : this.inString ? this.stringStart : this.pos;
    if (keepFrom <= 0) return;
    this.buf = this.buf.slice(keepFrom);
    this.pos -= keepFrom;
    if (this.itemStart >= 0) this.itemStart -= keepFrom;
    if (this.stringStart >= 0) this.stringStart -= keepFrom;
  }
}
