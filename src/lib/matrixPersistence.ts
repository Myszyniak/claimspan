import type { EvidenceMatrix, EvidenceMatrixBundle } from '../shared/types';

/** Serializes one editor's saves. Only revisions acknowledged to this editor are
 * rebased; a conflict from another editor is never retried with its newer token. */
export class MatrixSaveQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private revision: number;
  constructor(initial: EvidenceMatrix, private persist: (matrix: EvidenceMatrix) => Promise<EvidenceMatrixBundle>) {
    this.revision = initial.revision ?? 0;
  }
  adopt(matrix: EvidenceMatrix): void { this.revision = matrix.revision ?? 0; }
  /** Wait for all queued acknowledgements, including duplicate manual saves.
   * Failures remain exposed by save(); the owner decides whether its dirty draft
   * can be retried or must display a conflict. This never advances the revision. */
  async settled(): Promise<void> { await this.tail.catch(() => undefined); }
  save(matrix: EvidenceMatrix): Promise<EvidenceMatrixBundle> {
    const snapshot = structuredClone(matrix);
    const operation = this.tail.catch(() => undefined).then(async () => {
      const result = await this.persist({ ...snapshot, revision: this.revision });
      this.revision = result.matrix.revision ?? 0;
      return result;
    });
    this.tail = operation;
    return operation;
  }
}

const participants = new Set<() => Promise<void>>();
export function registerMatrixFlush(flush: () => Promise<void>): () => void {
  participants.add(flush);
  return () => { participants.delete(flush); };
}
export async function flushMatrixEdits(): Promise<void> {
  for (const flush of [...participants]) await flush();
}
