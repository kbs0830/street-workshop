// Saves run one at a time. Requests made while one is running share the next run, which
// reads the document when it starts and so includes all of them.
export class Saver {
  #write: () => Promise<void>;
  #changed: (error: unknown) => void;
  #chain: Promise<unknown> = Promise.resolve();
  #queued: Promise<void> | null = null;
  #wanted = 0;
  #done = 0;

  constructor(write: () => Promise<void>, changed: (error: unknown) => void) {
    this.#write = write;
    this.#changed = changed;
  }

  /** True while something has been asked for and is not on disk, failures included. */
  get dirty(): boolean {
    return this.#done < this.#wanted;
  }

  /** Resolves once a save that started after this call has committed. */
  request(): Promise<void> {
    this.#wanted += 1;
    if (!this.#queued) {
      const run = this.#chain.then(async () => {
        this.#queued = null;
        const covers = this.#wanted;
        try {
          await this.#write();
        } catch (error) {
          this.#changed(error);
          throw error;
        }
        this.#done = covers;
        this.#changed(null);
      });
      this.#queued = run;
      this.#chain = run.catch(() => {});
    }
    return this.#queued;
  }
}
