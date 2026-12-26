// Browsers slow the timers of a hidden or covered page to about one step per second, which stretches
// the many short pauses of a transfer. A worker's timers keep their pace. Every wait runs on both, and
// the first to finish counts, so a worker that is missing or fails to load changes nothing.
const waiting = new Map<number, () => void>()
let worker: Worker | undefined
let started = false
let serial = 0

function start() {
  started = true
  try {
    worker = new Worker(new URL('./timer-worker.ts', import.meta.url), {type: 'module'})
    worker.onmessage = ({data}: MessageEvent<number>) => waiting.get(data)?.()
  } catch {} // No workers here. The page timer does the job.
}

/** Runs `task` once after `ms`, on time even while the page is hidden. Returns a function that cancels it. */
export function after(ms: number, task: () => void): () => void {
  if (!started) start()
  const id = ++serial
  const cancel = () => {
    waiting.delete(id)
    clearTimeout(timer)
  }
  const run = () => {
    cancel()
    task()
  }
  const timer = setTimeout(run, ms)
  waiting.set(id, run)
  worker?.postMessage({id, ms})
  return cancel
}
