// Take snapshots before yielding. Serialize updates and removals for the same
// draft so an older write cannot recreate a discarded or saved draft.
export class DraftQueue {
  constructor() {
    this.pending = new Map();
  }

  run(path, operation) {
    const previous = this.pending.get(path) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.pending.set(path, next);
    const clear = () => {
      if (this.pending.get(path) === next) this.pending.delete(path);
    };
    next.then(clear, clear);
    return next;
  }
}

export const drafts = new DraftQueue();
