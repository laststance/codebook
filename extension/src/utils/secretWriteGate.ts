/**
 * Thrown by {@link SecretWriteGate.withWritePermit} when a learner secret was registered after a checkpoint took its secret snapshot, before the checkpoint staged or committed its bytes.
 * @example throw new StaleSecretSnapshotError(1, 2)
 */
export class StaleSecretSnapshotError extends Error {
  constructor(
    readonly expectedEpoch: number,
    readonly currentEpoch: number,
  ) {
    super(
      `Learner secret epoch advanced from ${expectedEpoch} to ${currentEpoch} before commit.`,
    )
  }
}

/**
 * Coordinates window-wide learner-secret registration (exclusive) against durable checkpoint publication (shared) with a monotonic `secretEpoch` and registration priority.
 * Why it exists: a checkpoint must never commit bytes masked under an older secret snapshot concurrently with a new secret entering the window, nor starve a pending secret registration behind continuous checkpoints; owned by {@link StudyService}.
 * @example
 * const gate = new SecretWriteGate()
 * const epoch = await gate.registerSecrets(() => true)
 * await gate.withWritePermit(epoch, () => commit())
 */
export class SecretWriteGate {
  private epoch = 0
  private activeWriters = 0
  private activeRegistration = false
  private pendingRegistrations = 0
  private readonly registrationWaiters: (() => void)[] = []
  private readonly writerWaiters: (() => void)[] = []
  private readonly drainWaiters: (() => void)[] = []

  /** Current monotonic secret epoch. */
  currentEpoch(): number {
    return this.epoch
  }

  /**
   * Acquires exclusive registration access (blocking new writers and draining in-flight writers), applies `mutate`, and advances `epoch` when `mutate` reports a new secret was added.
   * @param mutate - Adds the new secret(s) and returns `true` if the set grew.
   * @returns The epoch after registration completes.
   * @example await gate.registerSecrets(() => addToSet('hunter2'))
   */
  async registerSecrets(mutate: () => boolean): Promise<number> {
    this.pendingRegistrations += 1
    try {
      while (this.activeRegistration) {
        await new Promise<void>((resolve) =>
          this.registrationWaiters.push(resolve),
        )
      }
      this.activeRegistration = true
      try {
        while (this.activeWriters > 0) {
          await new Promise<void>((resolve) => this.drainWaiters.push(resolve))
        }
        if (mutate()) this.epoch += 1
        return this.epoch
      } finally {
        this.activeRegistration = false
      }
    } finally {
      this.pendingRegistrations -= 1
      this.wakeNext()
    }
  }

  /**
   * Acquires a shared write permit for `expectedEpoch`, throwing {@link StaleSecretSnapshotError} if the epoch already moved, and runs `work` while blocking exclusive secret registrations until `work` settles.
   * @param expectedEpoch - The epoch from the checkpoint's secret snapshot.
   * @param work - Staging and committing the checkpoint while the permit is held.
   * @returns What `work` returns.
   * @throws {@link StaleSecretSnapshotError} when `currentEpoch()` differs from `expectedEpoch`.
   * @example await gate.withWritePermit(snapshot.epoch, () => stageAndCommit())
   */
  async withWritePermit<Value>(
    expectedEpoch: number,
    work: () => Promise<Value>,
  ): Promise<Value> {
    // Registration priority: wait whenever a secret registration is running or queued.
    while (this.activeRegistration || this.pendingRegistrations > 0) {
      await new Promise<void>((resolve) => this.writerWaiters.push(resolve))
    }
    if (this.epoch !== expectedEpoch)
      throw new StaleSecretSnapshotError(expectedEpoch, this.epoch)
    this.activeWriters += 1
    try {
      return await work()
    } finally {
      this.activeWriters -= 1
      if (this.activeWriters === 0) {
        for (const resolve of this.drainWaiters.splice(0)) resolve()
      }
    }
  }

  /** Wakes the next queued secret registration, or all waiting writers when no registration remains. */
  private wakeNext(): void {
    if (this.registrationWaiters.length > 0) {
      this.registrationWaiters.shift()?.()
      return
    }
    if (!this.activeRegistration && this.pendingRegistrations === 0) {
      for (const resolve of this.writerWaiters.splice(0)) resolve()
    }
  }
}

/** Control hooks providing a secret snapshot and shared write permit when {@link ConfiguredBrowserRun} runs inside {@link StudyService}. */
interface SecretWriteGateControl<
  Snapshot extends { readonly secrets: ReadonlySet<string> },
> {
  readonly snapshotLearnerSecrets?: () => Snapshot
  readonly withSecretWritePermit?: (
    snapshot: Snapshot,
    work: () => Promise<void>,
  ) => Promise<void>
}

/** Retries `work` under `withPermit` up to `maxAttempts` times whenever {@link StaleSecretSnapshotError} fires; called by {@link runUnderSecretWriteGate}. */
async function retrySecretWritePermit<
  Snapshot extends { readonly secrets: ReadonlySet<string> },
>(
  snapshot: () => Snapshot,
  withPermit: (snapshot: Snapshot, work: () => Promise<void>) => Promise<void>,
  extraSecrets: ReadonlySet<string>,
  maxAttempts: number,
  work: (secrets: ReadonlySet<string>) => Promise<void>,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const current = snapshot()
    const merged = new Set<string>([...extraSecrets, ...current.secrets])
    try {
      await withPermit(current, () => work(merged))
      return
    } catch (error) {
      const canRetry =
        error instanceof StaleSecretSnapshotError && attempt + 1 < maxAttempts
      if (!canRetry) throw error
    }
  }
}

/**
 * Runs a private-evidence disk write under {@link SecretWriteGate} when `control` supplies both hooks, retrying up to `maxAttempts` times on {@link StaleSecretSnapshotError}, or falls back to `fallbackSecrets()` for standalone runs without a service gate.
 * Why it exists: {@link ConfiguredBrowserRun} persists private evidence files (`runtime.json`, `snapshot.json`) under the same stale-epoch retry policy as durable checkpoints while keeping retry and fallback branching cohesive and unit-testable.
 * @param control - Optional service control exposing `snapshotLearnerSecrets` and `withSecretWritePermit`.
 * @param extraSecrets - Run-local secrets merged with the window snapshot.
 * @param fallbackSecrets - Returns the secret set when no gate control is attached.
 * @param maxAttempts - Maximum attempts before propagating {@link StaleSecretSnapshotError}.
 * @param work - Disk-write callback receiving the merged secret set.
 * @returns Resolves once `work` finishes under a valid permit (or standalone fallback).
 * @example await runUnderSecretWriteGate(control, localSecrets, () => windowSecrets, 8, (secrets) => save(secrets))
 */
export async function runUnderSecretWriteGate<
  Snapshot extends { readonly secrets: ReadonlySet<string> },
>(
  control: SecretWriteGateControl<Snapshot> | undefined,
  extraSecrets: ReadonlySet<string>,
  fallbackSecrets: () => ReadonlySet<string>,
  maxAttempts: number,
  work: (secrets: ReadonlySet<string>) => Promise<void>,
): Promise<void> {
  const snapshot = control?.snapshotLearnerSecrets
  const withPermit = control?.withSecretWritePermit
  if (!snapshot || !withPermit) {
    await work(fallbackSecrets())
    return
  }
  await retrySecretWritePermit(
    snapshot,
    withPermit,
    extraSecrets,
    maxAttempts,
    work,
  )
}
