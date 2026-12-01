/** Buffer possible tag prefixes so split tags never reach stream consumers. */
export class ThinkTagFilter {
  private pending = "";

  push(text: string, final = false): string {
    const input = this.pending + text;
    this.pending = "";
    if (!final) {
      for (const tag of ["<think>", "</think>"]) {
        for (let length = 1; length < tag.length; length++) {
          if (input.endsWith(tag.slice(0, length))) this.pending = input.slice(-length);
        }
      }
    }
    return input.slice(0, input.length - this.pending.length).replace(/<\/?think>/g, "");
  }
}
