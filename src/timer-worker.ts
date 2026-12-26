// See timer.ts. Reports back when a wait is over.
onmessage = ({data: {id, ms}}: MessageEvent<{id: number; ms: number}>) => {
  setTimeout(() => postMessage(id), ms)
}
