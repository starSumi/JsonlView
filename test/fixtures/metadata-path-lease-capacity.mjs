import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

// This fixture owns one OS process: native lease capacity is shared by threads,
// so the full-budget assertion cannot run in a parallel Vitest worker.
const deadline = setTimeout(() => {
  process.stderr.write('metadata lease capacity fixture exceeded its 3000 ms deadline\n');
  process.exit(1);
}, 3_000);

if (isMainThread) {
  try {
    await checkCapacity(...process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
  }
} else {
  const addon = createRequire(import.meta.url)(workerData.binary);
  const lease = new addon.MetadataPathLease(workerData.database);
  if (workerData.mode === 'exit-before-ready') process.exit(7);
  if (workerData.mode === 'error-before-ready') throw new Error('synthetic worker failure');
  parentPort.once('message', (command) => {
    try {
      assert.equal(command, 'close');
    } finally {
      lease.close();
      clearTimeout(deadline);
      parentPort.close();
    }
  });
  if (workerData.mode !== 'stall-before-ready') parentPort.postMessage('ready');
}

async function checkCapacity(binary, database, mode = 'capacity') {
  assert.ok(['capacity', 'exit-before-ready', 'error-before-ready', 'stall-before-ready'].includes(mode), 'unknown capacity probe mode');
  const addon = createRequire(import.meta.url)(binary);
  assert.equal(addon.metadataPathLeaseCapability(), 8);
  assert.equal(addon.capabilities() & 8, 8);
  const leases = [];
  const acquire = () => {
    const lease = new addon.MetadataPathLease(database);
    leases.push(lease);
    return lease;
  };
  const closeAll = () => { for (const lease of leases.splice(0)) lease.close(); };
  const rejectOverflow = () => assert.throws(acquire, { message: 'metadata path lease unavailable' });
  let worker;
  try {
    for (let i = 0; i < 16; i += 1) acquire();
    rejectOverflow();
    leases[0].close();
    acquire();
    rejectOverflow();
    closeAll();

    worker = new Worker(new URL(import.meta.url), { workerData: { binary, database, mode } });
    // Observe exit immediately; errors are handled by the ready promise below.
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    await new Promise((resolve, reject) => {
      worker.once('error', (error) => reject(new Error(`capacity worker failed before ready: ${error.message}`)));
      worker.once('exit', (code) => reject(new Error(`capacity worker exited before ready (${code})`)));
      worker.once('message', (message) => {
        if (message === 'ready') resolve();
        else reject(new Error('capacity worker sent an unexpected readiness message'));
      });
    });
    for (let i = 0; i < 15; i += 1) acquire();
    rejectOverflow();
    worker.postMessage('close');
    assert.equal(await exited, 0, 'capacity worker must close and exit successfully');
    acquire();
    rejectOverflow();
    closeAll();
    acquire();
    closeAll();
    process.stdout.write(`${JSON.stringify({
      capacity: 16, overflowRejected: true, replacementAdmitted: true,
      replacementOverflowRejected: true, workerHeld: 1, mainWhileWorkerHeld: 15,
      sharedOverflowRejected: true, workerExitCode: 0, capacityAfterWorkerExit: 16,
      recoveryAfterClose: true,
    })}\n`);
  } finally {
    closeAll();
    if (worker !== undefined) await worker.terminate();
  }
}
